import { Clock, Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";

export const Remind = Workflow.make("Remind", {
  payload: { userId: Schema.String },
  idempotencyKey: ({ userId }) => userId,
});

// #region sleep-until
const day = Duration.toMillis(Duration.days(1));
const at17 = Duration.toMillis(Duration.hours(17));

export const RemindLive = Remind.toLayer(({ userId }) =>
  Effect.gen(function* () {
    // DurableClock.sleep takes a duration. Work out how long until 17:00 UTC in an activity, so
    // the answer is stored and a replay sleeps until the same moment.
    const wait = yield* Activity.make({
      name: "until-17",
      success: Schema.Finite,
      execute: Effect.map(Clock.currentTimeMillis, (now) => {
        const next = Math.floor((now - at17) / day) * day + day + at17;
        return next - now;
      }),
    });
    // The wake lands a few milliseconds after the moment, never before it.
    yield* DurableClock.sleep({ name: "wait-until-17", duration: Duration.millis(wait) });
    yield* Activity.make({ name: "remind", execute: Effect.log(`reminding ${userId}`) });
  }),
);
// #endregion sleep-until
