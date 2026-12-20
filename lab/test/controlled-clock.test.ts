import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Fiber, Schema } from "effect";
import { clockProbeServer as serve } from "../src/implementation/clock-probe-server.ts";
import declarations from "./controlled-clock.verifies.ts";

const budget = 2_000;

tests(declarations, {
  "fires-at-deadline": property(
    {
      steps: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_500 }))).check(
        Schema.isBetweenLength(1, 4),
      ),
    },
    ({ steps }) =>
      Effect.gen(function* () {
        const { clock, client, close, t0 } = yield* serve;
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
});
