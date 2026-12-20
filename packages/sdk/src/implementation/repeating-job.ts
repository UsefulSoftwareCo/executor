import { Cause, Effect, Schedule, type Duration } from "effect";

export const repeatEvery =
  (interval: Duration.Input, failed: string, options?: { readonly logCause: boolean }) =>
  <A, E, R>(pass: Effect.Effect<A, E, R>) =>
    pass.pipe(
      Effect.catchCause((cause) =>
        (options?.logCause ? Effect.logWarning(failed, cause) : Effect.logWarning(failed)).pipe(
          Effect.annotateLogs(
            "job.failure",
            Cause.hasDies(cause) ? "defect" : Cause.hasFails(cause) ? "failure" : "interrupted",
          ),
        ),
      ),
      Effect.repeat(Schedule.spaced(interval)),
    );
