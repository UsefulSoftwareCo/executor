import { expect } from "@effect/vitest";
import { Clock, Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";
import { makeRelistTurns, relistTurnLimits } from "../src/node/relist-turns.ts";

const { turnMs, quietMs, longestWaitMs } = relistTurnLimits;
const never = Number.POSITIVE_INFINITY;
type Lasts = number | "forever";

interface Turn {
  readonly app: string;
  readonly joined: number;
  readonly latest: number;
  readonly due: number;
  readonly at: number;
  readonly why: "quiet" | "waited";
  ended: number;
}

export const makeLine = Effect.gen(function* () {
  const test = yield* Effect.clockWith(Effect.succeed);
  let ahead = 0;
  const wall = () => test.currentTimeMillisUnsafe() + ahead;
  const clock: Clock.Clock = {
    ...test,
    currentTimeMillisUnsafe: wall,
    currentTimeMillis: Effect.sync(wall),
  };
  const now = () => Number(test.monotonicTimeNanosUnsafe() / 1_000_000n);
  const scope = yield* Scope.make();
  const fork = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.forkIn(Effect.provideService(work, Clock.Clock, clock), scope);
  const line = yield* makeRelistTurns(relistTurnLimits, (work) => Effect.asVoid(fork(work)));

  const waiting: Array<Omit<Turn, "due" | "at" | "why" | "ended">> = [];
  const turns: Array<Turn> = [];
  const problems: Array<string> = [];
  let running = 0;
  let active = now();
  const turnEnds = (turn: Turn) => Math.min(turn.ended, turn.at + turnMs);
  const allowed = (at: number) => {
    const [next] = waiting;
    if (next === undefined) return undefined;
    const last = turns.at(-1);
    const from = Math.max(next.joined, last === undefined ? 0 : turnEnds(last));
    if (at < from) return undefined;
    const quietAt = running === 0 ? active + quietMs : never;
    const waitedAt = next.joined + longestWaitMs;
    const due = Math.max(from, Math.min(quietAt, waitedAt));
    if (at < due) return undefined;
    return { due, why: due >= waitedAt ? ("waited" as const) : ("quiet" as const) };
  };
  const relist = (app: string, lasts: Lasts | "crashes") =>
    Effect.gen(function* () {
      const at = now();
      const turn = allowed(at);
      const next = waiting.shift();
      if (turn === undefined) problems.push(`${app} started before its turn`);
      if (next === undefined || turn === undefined) return;
      if (next.app !== app) problems.push(`${app} started in the turn of ${next.app}`);
      if (at !== turn.due) problems.push(`${app} started ${at - turn.due} ms after its turn came`);
      if (at > next.latest) problems.push(`${app} started ${at - next.latest} ms too late`);
      const started: Turn = { ...next, ...turn, at, ended: never };
      turns.push(started);
      if (lasts === "crashes") {
        started.ended = at;
        return yield* Effect.die("The listing crashed");
      }
      yield* lasts === "forever" ? Effect.never : Effect.sleep(lasts);
      started.ended = now();
    });
  const pass = (millis: number) =>
    Effect.gen(function* () {
      yield* TestClock.adjust(millis);
      if (allowed(now()) !== undefined) problems.push(`${waiting[0]?.app} was held back`);
      expect(problems).toEqual([]);
    });
  return {
    turns,
    waiting,
    find: (app: string, lasts: Lasts | "crashes") =>
      Effect.gen(function* () {
        const joined = now();
        if (!waiting.some((entry) => entry.app === app)) {
          active = joined;
          const latest = joined + longestWaitMs + (waiting.length + 1) * turnMs;
          waiting.push({ app, joined, latest });
        }
        yield* line.inTurn(app, relist(app, lasts));
      }).pipe(Effect.provideService(Clock.Clock, clock)),
    call: (lasts: Lasts | "fails") =>
      fork(
        line.duringCall(
          Effect.gen(function* () {
            running += 1;
            if (lasts === "fails") return yield* Effect.fail("The call failed");
            yield* lasts === "forever" ? Effect.never : Effect.sleep(lasts);
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                running -= 1;
                active = now();
              }),
            ),
          ),
        ),
      ),
    moveClock: (by: number) => {
      ahead += by;
    },
    stop: Scope.close(scope, Exit.void),
    pass,
    passSteps: (millis: number) =>
      Effect.gen(function* () {
        for (let passed = 0; passed < millis; passed += 500) yield* pass(500);
      }),
    drain: Effect.gen(function* () {
      while (waiting.length > 0) yield* pass(500);
    }),
    passStopped: (millis: number) => TestClock.adjust(millis),
  };
});
