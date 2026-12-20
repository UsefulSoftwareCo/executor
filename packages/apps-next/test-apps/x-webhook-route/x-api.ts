import type { Accounts } from "apps";
import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { xApi } from "./x-endpoint.ts";

const Webhooks = Schema.Struct({
  data: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String, url: Schema.String }))),
});
const Created = Schema.Struct({ data: Schema.Struct({ id: Schema.String }) });
const Subscribed = Schema.Struct({
  data: Schema.Struct({ subscription: Schema.Struct({ subscription_id: Schema.String }) }),
});

const read =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.filterStatusOk(response).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
    );

export const theAppsWebhook = (app: Accounts.Account, url: string) =>
  Effect.gen(function* () {
    const listed = yield* app.http.get(`${xApi}/2/webhooks`).pipe(Effect.flatMap(read(Webhooks)));
    const existing = (listed.data ?? []).find((hook) => hook.url === url);
    if (existing !== undefined) return existing.id;
    const created = yield* app.http
      .execute(
        HttpClientRequest.post(`${xApi}/2/webhooks`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ url }),
        ),
      )
      .pipe(Effect.flatMap(read(Created)));
    return created.data.id;
  });

export const subscribe = (member: Accounts.Account, webhookId: string, xUserId: string) =>
  member.http
    .execute(
      HttpClientRequest.post(`${xApi}/2/activity/subscriptions`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          event_type: "dm.received",
          filter: { user_id: xUserId },
          webhook_id: webhookId,
        }),
      ),
    )
    .pipe(
      Effect.flatMap(read(Subscribed)),
      Effect.map((body) => body.data.subscription.subscription_id),
    );

export const unsubscribe = (member: Accounts.Account, subscriptionId: string) =>
  member.http
    .del(`${xApi}/2/activity/subscriptions/${encodeURIComponent(subscriptionId)}`)
    .pipe(Effect.asVoid);
