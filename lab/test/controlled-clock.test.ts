import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Duration, Effect, Exit, Fiber, Schema } from "effect";
import { clockProbeServer as serve } from "../src/implementation/clock-probe-server.ts";
import declarations from "./controlled-clock.verifies.ts";

const budget = 2_000;
const saves = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }));

tests(declarations, {
  "fires-at-deadline": property(
    {
      steps: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_500 }))).check(
        Schema.isBetweenLength(1, 4),
      ),
    },
    ({ steps }) =>
      Effect.gen(function* () {
        const { clock, client, close, t0 } = yield* serve();
        const pending = yield* clock.fork(client.jobs.budget());
        yield* clock.settle;
        const registered = (yield* clock.pending).filter((sleep) => sleep.request !== undefined);
        expect(registered.map((sleep) => sleep.deadline - t0)).toEqual([budget]);
        const taken = steps.reduce<ReadonlyArray<number>>(
          (kept, step) =>
            kept.reduce((sum, value) => sum + value, 0) >= budget ? kept : [...kept, step],
          [],
        );
        yield* Effect.forEach(taken, (step) => clock.advance(`${step} millis`), { discard: true });
        const advanced = taken.reduce((sum, value) => sum + value, 0);
        if (advanced < budget) {
          const waiting = (yield* clock.pending).filter((sleep) => sleep.request !== undefined);
          expect(waiting.map((sleep) => sleep.deadline - t0)).toEqual([budget]);
          yield* clock.advance(`${budget - advanced} millis`);
        }
        expect(yield* Fiber.join(pending)).toEqual({ at: t0 + budget });
        expect(Exit.isSuccess(yield* close)).toBe(true);
      }),
    { runs: 20 },
  ),
  "answered-work-may-finish": property(
    { saves },
    ({ saves }) =>
      Effect.gen(function* () {
        const probe = yield* serve();
        yield* Effect.replicateEffect(
          probe.client.jobs.leave({ params: { kind: "saves" } }),
          saves,
        );
        yield* probe.clock.sleeping("1 second", saves);
        const closed = yield* probe.closeDuring(probe.finishSaves);
        expect(Exit.isSuccess(closed), String(closed)).toBe(true);
        expect(yield* probe.saved).toBe(saves);
      }),
    { runs: 5 },
  ),
  "forgotten-waits-are-reported": property(
    { saves },
    ({ saves }) =>
      Effect.gen(function* () {
        const unanswered = yield* serve();
        const requests = unanswered.client.jobs;
        yield* Effect.replicateEffect(requests.leave({ params: { kind: "saves" } }), saves);
        yield* unanswered.clock.sleeping("1 second", saves);
        const late = unanswered.clock
          .fork(requests.budget())
          .pipe(
            Effect.andThen(unanswered.clock.sleeping("2 seconds")),
            Effect.andThen(unanswered.finishSaves),
          );
        const reported = String(yield* unanswered.closeDuring(late));
        expect(reported).toContain("sleep 1000 ms");
        expect(reported).toContain("sleep 2000 ms");

        const givenUp = yield* serve();
        const request = yield* givenUp.clock.fork(
          givenUp.client.jobs.leave({ params: { kind: "never-answers" } }),
        );
        yield* givenUp.clock.sleeping("1 second");
        yield* Fiber.interrupt(request);
        expect(String(yield* givenUp.closeDuring(givenUp.finishSaves))).toContain("sleep 1000 ms");

        const limits = { leftover: Duration.seconds(1), quiet: Duration.seconds(1) };
        const saving = yield* serve(limits);
        yield* saving.client.jobs.leave({ params: { kind: "saves-then-waits" } });
        yield* saving.clock.sleeping("1 second");
        const goesOn = saving.finishSaves.pipe(
          Effect.andThen(saving.betweenWaits),
          Effect.andThen(saving.waitAgain),
        );
        expect(String(yield* saving.closeDuring(goesOn))).toContain("never advanced it");

        const between = yield* serve(limits);
        yield* between.client.jobs.leave({ params: { kind: "saves-then-waits" } });
        yield* between.clock.sleeping("1 second");
        yield* between.finishSaves;
        yield* between.betweenWaits;
        const waiting = (yield* between.clock.pending).filter(
          (sleep) => sleep.request !== undefined,
        );
        expect(waiting).toEqual([]);
        expect(String(yield* between.closeDuring(between.waitAgain))).toContain("sleep 3000 ms");
      }),
    { runs: 3 },
  ),
});
