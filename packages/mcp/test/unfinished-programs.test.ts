import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Deferred, Effect, Schema } from "effect";
import { failedStarts, interruptedStarts } from "../testing/interrupted-starts.ts";
import { programsWithApprovals } from "../testing/unfinished-programs.ts";
import declarations from "./unfinished-programs.verifies.ts";

const save = "return await tools.notes.save({});";
const minute = 60_000;

tests(declarations, {
  "a-timer-until-the-last-one-has-closed": property(
    {},
    () =>
      Effect.gen(function* () {
        const { run, slow, programs, timers, advance } = yield* programsWithApprovals(minute);
        yield* advance("1 minute");
        expect(yield* timers).toBe(0);
        const answer = yield* run("tools.notes.slow({}); return await tools.notes.read({});");
        expect(answer).toContain("completed");
        yield* Deferred.await(slow.started);
        expect(yield* programs).toBe(0);
        expect(yield* timers).toBe(1);
        yield* advance("20 seconds");
        expect(yield* timers).toBe(1);
        yield* Deferred.succeed(slow.finish, undefined);
        yield* advance("1 second");
        expect(yield* timers).toBe(0);
      }),
    { runs: 1 },
  ),
  "an-interrupted-start-leaves-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        const { left, started, programs } = yield* interruptedStarts;
        expect(started).toBeGreaterThan(0);
        expect(started).toBeLessThan(201);
        expect(left).toEqual([]);
        expect(programs).toBe(0);
      }),
    { runs: 1 },
  ),
  "a-failed-start-leaves-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* failedStarts).toEqual({ failed: 3, programs: 0 });
      }),
    { runs: 1 },
  ),
  "approvals-expire-on-time": property(
    { expiresIn: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 60 * minute })) },
    ({ expiresIn }) =>
      Effect.gen(function* () {
        const { run, approve, programs, requestIds, advance } =
          yield* programsWithApprovals(expiresIn);
        yield* run(save);
        expect(yield* approve(requestIds[0])).toBe("saved");
        yield* advance("90 seconds");
        yield* run(save);
        yield* advance(expiresIn - 1);
        expect(yield* programs).toBe(1);
        yield* advance(1_001);
        expect(yield* programs).toBe(0);
        expect(yield* approve(requestIds[1])).toBe("expired");
      }),
    { runs: 20 },
  ),
  "old-ends-are-forgotten": property(
    {},
    () =>
      Effect.gen(function* () {
        const { run, approve, requestIds, advance } = yield* programsWithApprovals(minute);
        yield* run(save);
        yield* run(save);
        const [answered, expired] = requestIds;
        expect(yield* approve(answered)).toBe("saved");
        yield* advance("1 minute");
        yield* advance("28 minutes");
        expect(yield* approve(answered)).toBe("answered");
        expect(yield* approve(expired)).toBe("expired");
        yield* advance("1 minute");
        expect(yield* approve(answered)).toBe("not-found");
        expect(yield* approve(expired)).toBe("expired");
        yield* advance("1 minute");
        expect(yield* approve(expired)).toBe("not-found");
      }),
    { runs: 1 },
  ),
  "ends-are-bounded": property(
    {},
    () =>
      Effect.gen(function* () {
        const { run, approve, requestIds, advance } = yield* programsWithApprovals(minute);
        const hundred =
          "await Promise.all(Array.from({ length: 100 }, () => tools.notes.save({})));";
        yield* Effect.replicateEffect(run(hundred), 42);
        expect(requestIds.length).toBe(4_200);
        yield* advance("1 minute");
        const forgotten = 4_200 - 4_096;
        expect(yield* approve(requestIds[forgotten - 1])).toBe("not-found");
        expect(yield* approve(requestIds[forgotten])).toBe("expired");
        expect(yield* approve(requestIds.at(-1))).toBe("expired");
      }),
    { runs: 1 },
  ),
});
