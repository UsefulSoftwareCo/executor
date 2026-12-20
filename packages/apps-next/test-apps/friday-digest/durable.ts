import { Duration, Effect } from "effect";
import { Activity, DurableClock, WorkflowEngine } from "effect/workflow";

export const retrying = <A, E, R>(
  activity: Effect.Effect<A, E, R>,
  options: { readonly name: string; readonly times: number; readonly pause: Duration.Input },
) => {
  const attempt = (
    n: number,
  ): Effect.Effect<A, E, R | WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance> =>
    activity.pipe(
      Effect.provideService(Activity.CurrentAttempt, n),
      Effect.catch((error) =>
        n > options.times
          ? Effect.fail(error)
          : DurableClock.sleep({
              name: `${options.name}-pause-${n}`,
              duration: options.pause,
            }).pipe(Effect.andThen(attempt(n + 1))),
      ),
    );
  return attempt(1);
};
