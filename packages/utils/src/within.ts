import { Effect, Exit, Fiber, Option } from "effect";

export const within = <A, E, R>(
  work: Effect.Effect<A, E, R>,
  triesMillis: ReadonlyArray<number>,
): Effect.Effect<A | undefined, never, R> =>
  Effect.gen(function* () {
    for (const millis of triesMillis) {
      // external: the Postgres client can need seconds to cancel a statement, so the work is detached
      // and nobody waits for a try that was given up.
      const fiber = yield* Effect.forkDetach(work, { startImmediately: true });
      const exit = yield* Fiber.await(fiber).pipe(
        Effect.timeoutOption(millis),
        Effect.ensuring(Effect.sync(() => fiber.interruptUnsafe())),
      );
      if (Option.isSome(exit) && Exit.isSuccess(exit.value)) return exit.value.value;
    }
    return undefined;
  });
