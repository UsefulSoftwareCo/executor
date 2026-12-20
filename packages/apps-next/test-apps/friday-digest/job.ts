import { Cron, DateTime, Effect, Stream } from "effect";
import { ClusterCron } from "effect/cluster";
import { accounts } from "./config.ts";
import { Digest } from "./digest.ts";

export const FridayDigest = ClusterCron.make({
  name: "friday-digest",
  cron: Cron.parseUnsafe("0 0 6 * * 5", "UTC"),
  execute: Effect.gen(function* () {
    const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
    yield* Stream.runForEach(accounts.user.github.all, (account) =>
      account.userId === undefined
        ? Effect.void
        : Digest.execute({ userId: account.userId, slot }, { discard: true }),
    );
  }).pipe(Effect.orDie),
});
