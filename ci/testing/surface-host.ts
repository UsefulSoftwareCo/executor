import { Duration, Effect, Ref, Schedule } from "effect";
import type { ProbeClock } from "../src/implementation/surface/probe-clock.ts";

export const repeatingHost = <E>(options: {
  readonly clock: ProbeClock;
  readonly everySeconds: number;
  readonly rest: Effect.Effect<void, E>;
  readonly longPollMillis: number;
}) =>
  Effect.gen(function* () {
    const passes = yield* Ref.make(0);
    yield* Effect.forkScoped(
      Ref.update(passes, (count) => count + 1).pipe(
        Effect.repeat(Schedule.spaced(Duration.seconds(options.everySeconds))),
      ),
      { startImmediately: true },
    );
    const builtIn = yield* Effect.context<never>();
    const longPoll = Effect.sleep(options.longPollMillis).pipe(
      Effect.as("answered"),
      Effect.provideContext(builtIn),
    );
    yield* options.rest;
    return {
      passes: Ref.get(passes),
      answer: options.clock.answer(longPoll, "GET /long-poll"),
    };
  });
