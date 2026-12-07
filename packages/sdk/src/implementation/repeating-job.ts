import { Effect, Schedule, type Duration } from "effect";

export const repeatEvery =
  (interval: Duration.Input, failed: string) =>
  <A, E, R>(pass: Effect.Effect<A, E, R>) =>
    pass.pipe(
      Effect.catchCause((cause) => Effect.logWarning(failed, cause)),
      Effect.repeat(Schedule.spaced(interval)),
    );
