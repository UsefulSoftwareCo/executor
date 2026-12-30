import { Access, App } from "apps";
import { Effect, Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { verifyPush } from "./pubsub-auth.ts";
import { settings } from "./settings.ts";
import { Triage } from "./triage.ts";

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

const member = (email: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    Effect.map(
      sql<{ user_id: string }>`SELECT user_id FROM mailboxes WHERE lower(email) = lower(${email})`,
      (rows) => Option.fromNullishOr(rows[0]?.user_id),
    ),
  );

export const GmailPush = HttpRouter.add(
  "POST",
  pushPath,
  Effect.gen(function* () {
    const refusal = yield* fromOurSubscription;
    if (Option.isSome(refusal)) return yield* turnedAway(refusal.value);
    const push = yield* HttpServerRequest.schemaBodyJson(Push);
    const decoded = Result.getOrUndefined(Base64.decodeString(push.message.data));
    const notification = yield* Schema.decodeUnknownEffect(Notification)(decoded ?? "");
    const userId = yield* member(notification.emailAddress);
    if (Option.isSome(userId)) {
      yield* Triage.execute(
        { userId: userId.value, reason: `push:${push.message.messageId}` },
        { discard: true },
      );
    }
    return HttpServerResponse.empty({ status: 204 });
  }).pipe(
    Effect.catchTags({
      SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
      HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
    }),
    Effect.orDie,
  ),
);
