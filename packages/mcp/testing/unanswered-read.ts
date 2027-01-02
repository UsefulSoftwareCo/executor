import { Effect } from "effect";
import { TestClock } from "effect/testing";

export const unansweredForAnHour = Effect.andThen(
  Effect.forkDetach(Effect.andThen(Effect.yieldNow, TestClock.adjust("1 hour"))),
  Effect.never,
);

export const answeredAfterFortySeconds = Effect.andThen(
  Effect.forkDetach(Effect.andThen(Effect.yieldNow, TestClock.adjust("40 seconds"))),
  Effect.sleep("40 seconds"),
);
