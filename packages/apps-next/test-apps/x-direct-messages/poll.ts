import { Cron, Effect } from "effect";
import { ClusterCron } from "effect/cluster";
import { accounts } from "./accounts.ts";
import { notePoll, polledMembers } from "./arrival.ts";
import { storeEvents } from "./cache.ts";
import { fetchUnstoredMedia, xUserOf } from "./sync.ts";
import { eventsPage } from "./x-api.ts";

const pollMember = (ownerId: string) =>
  Effect.gen(function* () {
    const account = yield* accounts.user.x.of(ownerId);
    const xUserId = yield* xUserOf(ownerId, account);
    const outcome = yield* eventsPage(account, undefined);
    if (outcome.kind === "limited")
      return yield* notePoll(
        ownerId,
        `X's rate limit was spent; it resets at ${new Date(outcome.resetAt * 1000).toISOString()}.`,
      );
    yield* storeEvents(
      ownerId,
      xUserId,
      outcome.page.data ?? [],
      outcome.page.includes?.media ?? [],
    );
    yield* fetchUnstoredMedia(ownerId);
    yield* notePoll(ownerId, null);
  }).pipe(
    Effect.catch((error) =>
      notePoll(
        ownerId,
        "_tag" in error
          ? `${error._tag}: ${"message" in error ? String(error.message) : ""}`
          : String(error),
      ),
    ),
  );

export const PollNewMessages = ClusterCron.make({
  name: "poll-new-messages",
  cron: Cron.parseUnsafe("0 * * * * *", "UTC"),
  calculateNextRunFromPrevious: true,
  execute: Effect.gen(function* () {
    for (const ownerId of yield* polledMembers) yield* pollMember(ownerId);
  }).pipe(Effect.orDie),
});
