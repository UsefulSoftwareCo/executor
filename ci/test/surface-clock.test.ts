import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Duration, Effect, Schema } from "effect";
import { onProbeClock } from "../src/implementation/surface/probe-clock.ts";
import { repeatingHost } from "../testing/surface-host.ts";
import declarations from "./surface-clock.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

tests(declarations, {
  "repeating-jobs-run-once-however-slow-the-host": property(
    {
      everySeconds: between(1, 20),
      startSeconds: between(21, 200),
      longPollSeconds: between(1, 40),
    },
    ({ everySeconds, startSeconds, longPollSeconds }) =>
      Effect.gen(function* () {
        const machine = yield* makeControlledClock(0);
        const longPollMillis = longPollSeconds * 1000;
        yield* onProbeClock([longPollMillis], (clock) =>
          Effect.gen(function* () {
            const host = yield* repeatingHost({
              clock,
              everySeconds,
              rest: machine.advance(Duration.seconds(startSeconds)),
              longPollMillis,
            });
            expect(yield* host.passes).toBe(1);
            expect(yield* host.answer).toEqual({ value: "answered", waitedMillis: longPollMillis });
            expect(yield* host.passes).toBe(1);
          }),
        ).pipe(Effect.scoped, Effect.provideService(Clock.Clock, machine.clock));
      }),
    {
      regressions: {
        "a job that sleeps as long as the long poll": {
          everySeconds: 20,
          startSeconds: 60,
          longPollSeconds: 20,
        },
      },
    },
  ),
});
