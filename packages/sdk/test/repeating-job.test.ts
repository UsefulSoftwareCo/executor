import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { StorageError } from "../src/contracts/shared.ts";
import { repeatEvery } from "../src/implementation/repeating-job.ts";
import declarations from "./repeating-job.verifies.ts";

const Pass = Schema.Literals(["succeeds", "fails", "dies", "interrupted"]);
type Pass = typeof Pass.Type;

const outcome = (pass: Pass): Effect.Effect<void, StorageError> =>
  pass === "succeeds"
    ? Effect.void
    : pass === "fails"
      ? Effect.fail(new StorageError())
      : pass === "dies"
        ? Effect.die(new Error("the pass died"))
        : Effect.interrupt;

tests(declarations, {
  "outlives-a-failed-pass": property(
    { passes: Schema.Array(Pass).check(Schema.isBetweenLength(1, 6)) },
    ({ passes }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const ran: Array<Pass> = [];
        const job = Effect.suspend(() => {
          const pass = passes[ran.length] ?? "succeeds";
          ran.push(pass);
          return outcome(pass);
        });
        yield* Effect.race(
          job.pipe(repeatEvery("1 second", "The job failed")),
          clock.advance("1 minute"),
        ).pipe(Effect.provideService(Clock.Clock, clock.clock));
        expect(ran.slice(0, passes.length)).toEqual(passes);
        expect(ran.length).toBeGreaterThan(passes.length);
        expect(yield* clock.pending).toEqual([]);
      }),
  ),
});
