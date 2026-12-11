import { Cron, DateTime, Effect, Layer, Stream } from "effect";
import { ClusterCron } from "effect/cluster";
import { accounts } from "./accounts.ts";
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

type PollLayer = Layer.Layer<never, never, Layer.Services<typeof PollInbox>>;

export const Inbox = Layer.unwrap(
  Effect.map(settings.PUBSUB_TOPIC.pipe(Effect.orDie), (topic): PollLayer =>
    topic === "" ? PollInbox : Layer.empty,
  ),
);
