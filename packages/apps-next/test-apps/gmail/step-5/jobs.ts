import { Clock, Cron, DateTime, Effect, Layer, Stream } from "effect";
import { ClusterCron } from "effect/cluster";
import { SqlClient } from "effect/sql";
import { accounts } from "./accounts.ts";
import { register } from "./hooks.ts";
import { settings } from "./settings.ts";
import { Triage } from "./triage.ts";

const eachMember = <E, R>(
  work: (account: Effect.Success<typeof accounts.user.gmail.mine>) => Effect.Effect<void, E, R>,
) =>
  accounts.user.gmail.all.pipe(
    Stream.runForEach((account) =>
      work(account).pipe(
        Effect.catch((error) => Effect.logWarning(`skipped ${account.userId}`, error)),
      ),
    ),
  );

export const PollInbox = ClusterCron.make({
  name: "poll-inbox",
  cron: Cron.parseUnsafe("0 * * * * *", "UTC"),
  execute: Effect.gen(function* () {
    const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
    yield* eachMember((account) =>
      Triage.execute({ userId: account.userId!, reason: `poll:${slot}` }, { discard: true }),
    );
  }).pipe(Effect.orDie),
});

const renewWithin = 2 * 24 * 60 * 60 * 1000;

export const RenewWatches = ClusterCron.make({
  name: "renew-watches",
  cron: Cron.parseUnsafe("0 0 * * * *", "UTC"),
  execute: Effect.gen(function* () {
    const topic = yield* settings.PUBSUB_TOPIC;
    if (topic === "") return;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    const watched = yield* sql<{ user_id: string; watch_expires_at: number | null }>`
      SELECT user_id, watch_expires_at FROM mailboxes`;
    const current = new Map(watched.map((row) => [row.user_id, row.watch_expires_at]));
    yield* eachMember((account) => {
      const expiresAt = current.get(account.userId!);
      return expiresAt === null || expiresAt === undefined || expiresAt < now + renewWithin
        ? register(account, null, topic)
        : Effect.void;
    });
  }).pipe(Effect.orDie),
});

type PollLayer = Layer.Layer<never, never, Layer.Services<typeof PollInbox>>;

export const Inbox = Layer.merge(
  RenewWatches,
  Layer.unwrap(
    Effect.map(settings.PUBSUB_TOPIC.pipe(Effect.orDie), (topic): PollLayer =>
      topic === "" ? PollInbox : Layer.empty,
    ),
  ),
);
