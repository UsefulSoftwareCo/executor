import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Clock, Deferred, Duration, Effect, FileSystem, Schema } from "effect";
import {
  isLimited,
  jobPatience,
  lastWaitMinutes,
  patience,
  patiently,
} from "../src/implementation/patient.ts";
import declarations from "./patient-commands.verifies.ts";

const minute = 60_000;
const refusals = {
  installation: "gh: API rate limit exceeded for installation ID 1. (HTTP 403)",
  secondary: "gh: You have exceeded a secondary rate limit. (HTTP 403)",
  git: "fatal: unable to access: The requested URL returned error: 429",
  forbidden: "gh: Resource not accessible by integration (HTTP 403)",
  missing: "gh: Not Found (HTTP 404)",
} as const;

interface Sleeper {
  readonly until: number;
  readonly wake: Deferred.Deferred<void>;
}

const clockFrom = (ambient: Clock.Clock, start: number) => {
  const state = { now: start, running: 1 };
  let sleepers: ReadonlyArray<Sleeper> = [];
  const wakeWhenAllSleep = Effect.suspend(() => {
    if (sleepers.length === 0 || sleepers.length < state.running) return Effect.void;
    state.now = Math.min(...sleepers.map(({ until }) => until));
    const due = sleepers.filter(({ until }) => until <= state.now);
    sleepers = sleepers.filter(({ until }) => until > state.now);
    return Effect.forEach(due, ({ wake }) => Deferred.succeed(wake, undefined), { discard: true });
  });
  const clock: Clock.Clock = {
    ...ambient,
    currentTimeMillis: Effect.sync(() => state.now),
    currentTimeMillisUnsafe: () => state.now,
    sleep: (duration) =>
      Effect.gen(function* () {
        const wake = yield* Deferred.make<void>();
        sleepers = [...sleepers, { until: state.now + Duration.toMillis(duration), wake }];
        yield* wakeWhenAllSleep;
        yield* Deferred.await(wake);
      }),
  };
  const ended = Effect.sync(() => void (state.running -= 1)).pipe(Effect.andThen(wakeWhenAllSleep));
  return { clock, state, ended };
};

const refusedTimes = (times: number, text: string) => {
  const seen = { runs: 0 };
  const command = Effect.sync(() => {
    seen.runs += 1;
    return seen.runs > times
      ? { code: 0, stdout: "done", stderr: "" }
      : { code: 1, stdout: "", stderr: text };
  });
  return { seen, command };
};

const times = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }));

tests(declarations, {
  "a-rate-limit-is-waited-out": property(
    {
      refusal: Schema.Literals(["installation", "secondary", "git", "forbidden", "missing"]),
      steps: Schema.Array(Schema.Array(times).check(Schema.isBetweenLength(1, 4))).check(
        Schema.isBetweenLength(1, 3),
      ),
      minutes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
      startsAfter: Schema.Literals([0, lastWaitMinutes]),
    },
    ({ refusal, steps, minutes, startsAfter }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped();
        const ambient = yield* Effect.clockWith(Effect.succeed);
        const { clock, state, ended } = clockFrom(ambient, 1_000 * minute);
        const limited = refusal !== "forbidden" && refusal !== "missing";
        let left = limited && startsAfter < lastWaitMinutes ? minutes : 0;
        yield* jobPatience(minutes, directory).pipe(Effect.provideService(Clock.Clock, clock));
        state.now += startsAfter * minute;
        for (const together of steps) {
          const shared = yield* jobPatience(minutes, directory).pipe(
            Effect.provideService(Clock.Clock, clock),
          );
          const before = state.now;
          const commands = together.map((count) => refusedTimes(count, refusals[refusal]));
          state.running = commands.length;
          const results = yield* Effect.forEach(
            commands,
            ({ command }) =>
              patiently("a command", command, { patience: shared }).pipe(Effect.tap(() => ended)),
            { concurrency: "unbounded" },
          ).pipe(Effect.provideService(Clock.Clock, clock));
          const waited = Math.min(Math.max(...together), left);
          left -= waited;
          expect(state.now - before).toBe(waited * minute);
          expect(shared.spent).toBe(limited && startsAfter < lastWaitMinutes ? minutes - left : 0);
          for (const [index, count] of together.entries()) {
            expect(results[index]?.code).toBe(count <= waited ? 0 : 1);
            expect(commands[index]?.seen.runs).toBe(Math.min(count, waited) + 1);
          }
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
  "no-wait-begins-late": property(
    {
      starts: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 90 }))).check(
        Schema.isBetweenLength(1, 5),
      ),
      fault: Schema.Literals([refusals.installation, "fatal: unable to access: HTTP 502"]),
    },
    ({ starts, fault }) =>
      Effect.gen(function* () {
        const ambient = yield* Effect.clockWith(Effect.succeed);
        const last = lastWaitMinutes * minute;
        const { clock, state, ended } = clockFrom(ambient, last - minute);
        const began: Array<number> = [];
        const watched: Clock.Clock = {
          ...clock,
          sleep: (duration) =>
            Effect.sync(() => void began.push(state.now)).pipe(
              Effect.andThen(clock.sleep(duration)),
            ),
        };
        const shared = { ...patience(60), noWaitAfter: last };
        state.running = starts.length;
        yield* Effect.forEach(
          starts,
          (seconds) =>
            clock.sleep(Duration.seconds(seconds)).pipe(
              Effect.andThen(
                patiently("a command", refusedTimes(99, fault).command, { patience: shared }).pipe(
                  Effect.provideService(Clock.Clock, watched),
                ),
              ),
              Effect.tap(() => ended),
            ),
          { concurrency: "unbounded" },
        );
        expect(began.filter((at) => at >= last)).toEqual([]);
      }),
  ),
  "only-the-failure-is-read": property(
    { title: Schema.Literals(["Fix rate limits", "Answer HTTP 429 sooner"]) },
    ({ title }) =>
      Effect.sync(() => {
        const page = JSON.stringify([{ name: title }]);
        expect(isLimited({ code: 1, stdout: page, stderr: refusals.forbidden })).toBe(false);
        expect(isLimited({ code: 1, stdout: page, stderr: refusals.secondary })).toBe(true);
      }),
  ),
  "a-repeat-asks-first": property({ refused: times, allowed: times }, ({ refused, allowed }) =>
    Effect.gen(function* () {
      const ambient = yield* Effect.clockWith(Effect.succeed);
      const { clock } = clockFrom(ambient, 0);
      let asked = 0;
      const { seen, command } = refusedTimes(refused, refusals.installation);
      const result = yield* patiently("a command", command, {
        patience: patience(6),
        beforeRetry: Effect.suspend(() => {
          asked += 1;
          return asked > allowed ? Effect.fail("not any more") : Effect.void;
        }),
      }).pipe(Effect.result, Effect.provideService(Clock.Clock, clock));
      expect(result._tag).toBe(refused > allowed ? "Failure" : "Success");
      expect(seen.runs).toBe(Math.min(refused, allowed) + 1);
    }),
  ),
});
