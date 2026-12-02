import { expect } from "@effect/vitest";
import {
  journeyDefaults,
  JourneyStepFailed,
  makeControlledClock,
  property,
  scaled,
  tests,
} from "@executor-js/lab";
import { Clock, Effect, Exit, Ref, Schema } from "effect";
import { untilListed } from "../src/implementation/tool-calls-recorded.ts";
import declarations from "./tool-calls-recorded.verifies.ts";

const app = { id: "app_notebook", name: "Notebook" };
const expected = ["failed", "denied"];
const limit = scaled(journeyDefaults.stepWithinSeconds);

const driven = (read: Effect.Effect<ReadonlyArray<string>>, advance: number) =>
  Effect.gen(function* () {
    const clock = yield* makeControlledClock(0);
    const waiting = untilListed(read, app, expected).pipe(
      Effect.provideService(Clock.Clock, clock.clock),
      Effect.exit,
    );
    const driver = clock
      .sleeping("100 millis")
      .pipe(Effect.andThen(clock.advance(`${advance} millis`)), Effect.andThen(Effect.never));
    return yield* Effect.race(waiting, driver);
  });

tests(declarations, {
  "waits-until-listed": property(
    { before: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })) },
    ({ before }) =>
      Effect.gen(function* () {
        const reads = yield* Ref.make(0);
        const read = Ref.updateAndGet(reads, (count) => count + 1).pipe(
          Effect.map((count) =>
            count > before ? ["denied", "failed"] : count > before / 2 ? ["failed"] : [],
          ),
        );
        const listed = yield* driven(read, before * 100);
        expect(Exit.isSuccess(listed)).toBe(true);
        expect(yield* Ref.get(reads)).toBe(before + 1);

        const partly = yield* driven(Effect.succeed(["failed"]), limit * 1000);
        expect(partly).toEqual(
          Exit.fail(
            new JourneyStepFailed({
              surface: "api",
              step: "wait until the tool call log lists Notebook's calls",
              detail: `after ${limit} seconds the tool call log listed failed for Notebook, not denied, failed`,
            }),
          ),
        );
      }),
    { runs: 20 },
  ),
});
