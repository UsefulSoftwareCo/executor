import { Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow, WorkflowEngine } from "effect/workflow";

export class SlackRefused extends Schema.TaggedError<SlackRefused>()("SlackRefused", {
  status: Schema.Number,
  message: Schema.String,
}) {}

declare const postToSlack: (text: string) => Effect.Effect<void, SlackRefused>;

// #region backoff
export const Announce = Workflow.make("Announce", {
  payload: { text: Schema.String },
  // The run's failure, stored with the run: an agent reading it sees the real error.
  error: SlackRefused,
  idempotencyKey: ({ text }) => text,
});

// One activity, run up to `times` times with a growing durable pause between attempts. Each
// attempt is stored under the activity's name and its attempt number (Activity.CurrentAttempt),
// which is how Activity.retry itself works; this adds the pause it has not.
const withBackoff = <A, E, R>(activity: Effect.Effect<A, E, R>, name: string, times: number) => {
  const attempt = (
    n: number,
  ): Effect.Effect<A, E, R | WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance> =>
    activity.pipe(
      Effect.provideService(Activity.CurrentAttempt, n),
      Effect.catch((error) =>
        n >= times
          ? Effect.fail(error)
          : DurableClock.sleep({
              name: `${name}-pause-${n}`,
              duration: Duration.seconds(30 * 2 ** (n - 1)),
            }).pipe(Effect.andThen(attempt(n + 1))),
      ),
    );
  return attempt(1);
};

export const AnnounceLive = Announce.toLayer(({ text }) =>
  withBackoff(
    // `error` makes a failure an outcome the engine stores and the workflow can catch;
    // without it a failure is a defect.
    Activity.make({ name: "post", error: SlackRefused, execute: postToSlack(text) }),
    "post",
    5,
  ),
);
// #endregion backoff
