import { Access, App, Webhooks } from "apps";
import { Clock, Cron, Effect, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { accounts } from "./accounts.ts";
import { forgetMailbox, watchMailbox } from "./mailboxes.ts";
import { verifyPush } from "./pubsub-auth.ts";
import { settings } from "./settings.ts";
import { Triage } from "./triage.ts";

export const pushPath = "/webhooks/gmail";

export const access = Access.declare({ public: [pushPath] });

export const pushAddress = Effect.map(App.url, (url) => `${url}${pushPath}`);

const Push = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.Struct({ data: Schema.String, messageId: Schema.String }),
    subscription: Schema.String,
  }),
);

const Notification = Schema.fromJsonString(
  Schema.Struct({
    emailAddress: Schema.String,
    historyId: Schema.Union([Schema.String, Schema.Finite]),
  }),
);

const pushOf = (body: Uint8Array) =>
  Schema.decodeUnknownEffect(Push)(new TextDecoder().decode(body));

const fromOurSubscription = {
  verify: ({ headers, body }) =>
    Effect.gen(function* () {
      const subscription = yield* settings.PUBSUB_SUBSCRIPTION.pipe(Effect.orDie);
      const serviceAccount = yield* settings.PUBSUB_PUSH_SERVICE_ACCOUNT.pipe(Effect.orDie);
      if (subscription === "" || serviceAccount === "") return false;
      const signed = yield* verifyPush(headers["authorization"], {
        audience: yield* pushAddress,
        serviceAccount,
      }).pipe(
        Effect.as(true),
        Effect.catchTag("PushRefused", (refused) =>
          Effect.as(Effect.logWarning(`push refused: ${refused.message}`), false),
        ),
      );
      if (!signed) return false;
      const push = yield* Effect.option(pushOf(body));
      return push._tag === "Some" && push.value.subscription === subscription;
    }),
} satisfies Webhooks.Signature<unknown>;

const topic = settings.PUBSUB_TOPIC.pipe(Effect.orDie);
const renewWithin = 2 * 24 * 60 * 60 * 1000;

export const GmailPush = Webhooks.make({
  account: accounts.user.gmail,
  path: pushPath,
  state: Schema.Struct({ expiresAt: Schema.NullOr(Schema.Finite) }),
  signature: fromOurSubscription,
  route: ({ body }) =>
    Effect.gen(function* () {
      const push = yield* pushOf(body);
      const decoded = Result.getOrUndefined(Base64.decodeString(push.message.data));
      const notification = yield* Schema.decodeUnknownEffect(Notification)(decoded ?? "");
      return [notification.emailAddress];
    }),
  register: ({ account }) =>
    Effect.flatMap(topic, (topicName) => watchMailbox(account, account.externalId, topicName)),
  unregister: ({ account, state }) => forgetMailbox(account, state.expiresAt),
  renew: {
    cron: Cron.parseUnsafe("0 0 * * * *", "UTC"),
    run: ({ account, state }) =>
      Effect.gen(function* () {
        const topicName = yield* topic;
        const now = yield* Clock.currentTimeMillis;
        if (topicName === "") return state;
        if (state.expiresAt !== null && state.expiresAt >= now + renewWithin) return state;
        return yield* watchMailbox(account, null, topicName);
      }),
  },
  handle: ({ account, delivery }) =>
    Effect.gen(function* () {
      const push = yield* pushOf(delivery.body);
      yield* Triage.execute(
        { userId: account.userId!, reason: `push:${push.message.messageId}` },
        { discard: true },
      );
    }),
});
