import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { StorageError } from "../src/contracts/shared.ts";
import { deliverEvents } from "../src/implementation/event-worker.ts";
import declarations from "./event-delivery.verifies.ts";

const Pass = Schema.Literals(["more", "idle", "fails", "dies"]);
type Pass = typeof Pass.Type;

const outcome = (pass: Pass): Effect.Effect<boolean, StorageError> =>
  pass === "more"
    ? Effect.succeed(true)
    : pass === "idle"
      ? Effect.succeed(false)
      : pass === "fails"
        ? Effect.fail(new StorageError())
        : Effect.die(new Error("the pass died"));

tests(declarations, {
  "outlives-a-failed-pass": property(
    { passes: Schema.Array(Pass).check(Schema.isBetweenLength(1, 6)) },
    ({ passes }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const ran: Array<Pass> = [];
        const engine = {
          events: {
            deliver: () =>
              Effect.suspend(() => {
                const pass = passes[ran.length] ?? "idle";
                ran.push(pass);
                return outcome(pass);
              }),
          },
        };
        yield* Effect.race(deliverEvents(engine), clock.advance("1 minute")).pipe(
          Effect.provideService(Clock.Clock, clock.clock),
        );
        expect(ran.slice(0, passes.length)).toEqual(passes);
        expect(ran.length).toBeGreaterThan(passes.length);
        expect(yield* clock.pending).toEqual([]);
      }),
  ),
});
