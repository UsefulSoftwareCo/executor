// #region workflow
import { Session } from "apps";
import { Clock, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";

export const Digest = Workflow.make("Digest", {
  payload: { userId: Schema.String, week: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ userId, week }) => `${userId}:${week}`,
  // Each run is recorded as this member's: the payload's userId names them.
}).annotate(Session.RunsFor, "userId");

export const DigestLive = Digest.toLayer(({ userId, week }) =>
  Effect.gen(function* () {
    // A side effect, or a read of the clock, goes in an activity: its result is stored, and on
    // the next wake the body runs again from the top and gets the stored result back.
    const startedAt = yield* Activity.make({
      name: "started-at",
      success: Schema.Finite,
      execute: Clock.currentTimeMillis,
    });
    const count = yield* Activity.make({
      name: "gather",
      success: Schema.Finite,
      execute: Effect.succeed(42),
    });
    // A durable sleep: the app may be stopped while it waits; nothing in memory survives it.
    yield* DurableClock.sleep({ name: "wait-a-day", duration: "1 day" });
    // A failing activity fails the run; retry the ones that are safe to run again.
    yield* Activity.make({
      name: "send",
      execute: Effect.log(`digest for ${userId} (${week}): ${count} items since ${startedAt}`),
    }).pipe(Activity.retry({ times: 3 }));
    return `sent ${week}`;
  }),
);
// #endregion workflow

// #region workflow-wrong
export const Wrong = Workflow.make("Wrong", {
  payload: { userId: Schema.String },
  idempotencyKey: ({ userId }) => userId,
});

export const WrongLive = Wrong.toLayer(() =>
  Effect.gen(function* () {
    // Wrong: read outside an activity, so each wake reads a different time,
    // and the body's later steps no longer match what it did before.
    const startedAt = yield* Clock.currentTimeMillis;
    yield* DurableClock.sleep({ name: "wait", duration: "1 hour" });
    yield* Effect.log(`started at ${startedAt}`);
  }),
);
// #endregion workflow-wrong
