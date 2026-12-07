import { Effect, Schedule, type Duration } from "effect";

export const repeatEvery =
  (interval: Duration.Input, failed: string) =>
  <A, E, R>(pass: Effect.Effect<A, E, R>) =>
    pass.pipe(
      Effect.catch(() => Effect.logWarning(failed)),
      Effect.repeat(Schedule.spaced(interval)),
    );
