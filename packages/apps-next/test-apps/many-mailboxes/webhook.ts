import { Access, App } from "apps";
import { Clock, Effect, Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { verifyPush } from "./pubsub-auth.ts";
import { settings } from "./settings.ts";

export const pushPath = "/webhooks/gmail";

export const access = Access.declare({ public: [pushPath] });

export const pushAddress = Effect.map(App.url, (url) => `${url}${pushPath}`);

const Push = Schema.Struct({
  message: Schema.Struct({ data: Schema.String, messageId: Schema.String }),
  subscription: Schema.String,
});

const Notification = Schema.fromJsonString(
  Schema.Struct({
    emailAddress: Schema.String,
    historyId: Schema.Union([Schema.String, Schema.Finite]),
  }),
);

const turnedAway = (why: string) =>
  Effect.as(Effect.logWarning(`push refused: ${why}`), HttpServerResponse.empty({ status: 403 }));

const fromOurSubscription = Effect.gen(function* () {
  const subscription = yield* settings.PUBSUB_SUBSCRIPTION.pipe(Effect.orDie);
  const serviceAccount = yield* settings.PUBSUB_PUSH_SERVICE_ACCOUNT.pipe(Effect.orDie);
  if (subscription === "" || serviceAccount === "") {
    return Option.some("the push subscription and its service account are not set");
  }
  const request = yield* HttpServerRequest.HttpServerRequest;
  const refusal = yield* verifyPush(request.headers["authorization"], {
    audience: yield* pushAddress,
    serviceAccount,
  }).pipe(
    Effect.as(Option.none<string>()),
    Effect.catchTag("PushRefused", (refused) => Effect.succeed(Option.some(refused.message))),
  );
  if (Option.isSome(refusal)) return refusal;
  const push = yield* HttpServerRequest.schemaBodyJson(Push);
  return push.subscription === subscription
    ? Option.none<string>()
    : Option.some(`it came through ${push.subscription}, not ${subscription}`);
});

export const GmailPush = HttpRouter.add(
  "POST",
  pushPath,
  Effect.gen(function* () {
    const refusal = yield* fromOurSubscription;
    if (Option.isSome(refusal)) return yield* turnedAway(refusal.value);
    const push = yield* HttpServerRequest.schemaBodyJson(Push);
    const decoded = Result.getOrUndefined(Base64.decodeString(push.message.data));
    const notification = yield* Schema.decodeUnknownEffect(Notification)(decoded ?? "");
    const sql = yield* SqlClient.SqlClient;
    const mailbox = yield* sql<{ account_id: string }>`
      SELECT account_id FROM mailboxes WHERE lower(email) = lower(${notification.emailAddress})`;
    const accountId = mailbox[0]?.account_id;
    if (accountId !== undefined)
      yield* sql`INSERT INTO pushes (message_id, account_id, email, at)
        VALUES (${push.message.messageId}, ${accountId}, ${notification.emailAddress},
          ${yield* Clock.currentTimeMillis})
        ON CONFLICT (message_id) DO NOTHING`;
    return HttpServerResponse.empty({ status: 204 });
  }).pipe(
    Effect.catchTags({
      SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
      HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
    }),
    Effect.orDie,
  ),
);
