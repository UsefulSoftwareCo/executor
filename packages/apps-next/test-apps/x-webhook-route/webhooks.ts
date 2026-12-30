import { Webhooks } from "apps";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { accounts, settings } from "./accounts.ts";
import { subscribe, theAppsWebhook, unsubscribe } from "./x-api.ts";

const Message = Schema.Struct({
  id: Schema.String,
  message_create: Schema.Struct({
    sender_id: Schema.String,
    message_data: Schema.Struct({ text: Schema.optionalKey(Schema.String) }),
  }),
});
const Delivery = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      event_type: Schema.String,
      filter: Schema.Struct({ user_id: Schema.String }),
      payload: Schema.Struct({ direct_message_events: Schema.optionalKey(Schema.Array(Message)) }),
    }),
  }),
);

const parsed = (body: Uint8Array) =>
  Schema.decodeUnknownEffect(Delivery)(new TextDecoder().decode(body));

export const messages = Webhooks.make({
  account: accounts.user.x,
  path: "/webhooks/x",
  state: Schema.Struct({ webhookId: Schema.String, subscriptionId: Schema.String }),
  signature: Webhooks.hmacSha256({
    header: "x-twitter-webhooks-signature-oauth2",
    prefix: "sha256=",
    encoding: "base64",
  }),
  secret: settings.X_CLIENT_SECRET,
  handshake: Webhooks.xCrc,
  route: ({ body }) => Effect.map(parsed(body), (delivery) => [delivery.data.filter.user_id]),
  register: ({ account, callbackUrl }) =>
    Effect.gen(function* () {
      const webhookId = yield* theAppsWebhook(yield* accounts.app.xApp, callbackUrl);
      const subscriptionId = yield* subscribe(account, webhookId, account.externalId ?? "");
      return { webhookId, subscriptionId };
    }),
  unregister: ({ account, state }) => unsubscribe(account, state.subscriptionId),
  handle: ({ account, delivery }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { data } = yield* parsed(delivery.body);
      for (const event of data.payload.direct_message_events ?? []) {
        yield* sql`INSERT INTO messages (id, user_id, sender_id, text)
          VALUES (${event.id}, ${account.userId ?? ""}, ${event.message_create.sender_id}, ${event.message_create.message_data.text ?? ""})
          ON CONFLICT (id) DO NOTHING`;
      }
    }),
});
