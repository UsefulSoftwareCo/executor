import type { Accounts } from "apps";
import { Clock, Effect, Option, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { xApi } from "./x-endpoint.ts";

export const DmEvent = Schema.Struct({
  id: Schema.String,
  event_type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  sender_id: Schema.optionalKey(Schema.String),
  dm_conversation_id: Schema.optionalKey(Schema.String),
  created_at: Schema.optionalKey(Schema.String),
  attachments: Schema.optionalKey(
    Schema.Struct({ media_keys: Schema.optionalKey(Schema.Array(Schema.String)) }),
  ),
});
export type DmEvent = typeof DmEvent.Type;

export const MediaVariant = Schema.Struct({
  url: Schema.String,
  content_type: Schema.optionalKey(Schema.String),
  bit_rate: Schema.optionalKey(Schema.Number),
});

export const Media = Schema.Struct({
  media_key: Schema.String,
  type: Schema.String,
  url: Schema.optionalKey(Schema.String),
  preview_image_url: Schema.optionalKey(Schema.String),
  variants: Schema.optionalKey(Schema.Array(MediaVariant)),
});
export type Media = typeof Media.Type;

export const mediaSource = (media: Media) => {
  if (media.url !== undefined) return { url: media.url, contentType: undefined };
  const best = (media.variants ?? []).toSorted((a, b) => (b.bit_rate ?? 0) - (a.bit_rate ?? 0))[0];
  return best === undefined ? undefined : { url: best.url, contentType: best.content_type };
};

export const EventsPage = Schema.Struct({
  data: Schema.optionalKey(Schema.Array(DmEvent)),
  includes: Schema.optionalKey(Schema.Struct({ media: Schema.optionalKey(Schema.Array(Media)) })),
  meta: Schema.optionalKey(
    Schema.Struct({
      result_count: Schema.optionalKey(Schema.Number),
      next_token: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type EventsPage = typeof EventsPage.Type;

const Me = Schema.Struct({
  data: Schema.Struct({ id: Schema.String, username: Schema.String, name: Schema.String }),
});

const Sent = Schema.Struct({
  data: Schema.Struct({ dm_conversation_id: Schema.String, dm_event_id: Schema.String }),
});

const Webhooks = Schema.Struct({
  data: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, url: Schema.String, valid: Schema.Boolean })),
  ),
});

const CreatedWebhook = Schema.Struct({
  data: Schema.Struct({ id: Schema.String, url: Schema.String, valid: Schema.Boolean }),
});

const CreatedSubscription = Schema.Struct({
  data: Schema.Struct({
    subscription: Schema.Struct({ subscription_id: Schema.String, event_type: Schema.String }),
  }),
});

export class XApiError extends Schema.TaggedError<XApiError>()("XApiError", {
  operation: Schema.String,
  status: Schema.Number,
  code: Schema.NullOr(Schema.String),
  message: Schema.String,
}) {}

const XProblem = Schema.Struct({
  errors: Schema.Array(Schema.Struct({ message: Schema.String })),
});
const problemCode = (text: string) =>
  Schema.decodeUnknownOption(Schema.fromJsonString(XProblem))(text).pipe(
    Option.flatMap((problem) => Option.fromNullishOr(problem.errors[0]?.message)),
    Option.getOrNull,
  );

export interface RateLimit {
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: number;
}

export type PageOutcome =
  | { readonly kind: "page"; readonly page: EventsPage; readonly rate: RateLimit | undefined }
  | { readonly kind: "limited"; readonly resetAt: number };

const header = (response: HttpClientResponse.HttpClientResponse, name: string) => {
  const value = Number(response.headers[name]);
  return Number.isFinite(value) ? value : undefined;
};

export const rateLimitOf = (
  response: HttpClientResponse.HttpClientResponse,
): RateLimit | undefined => {
  const limit = header(response, "x-rate-limit-limit");
  const remaining = header(response, "x-rate-limit-remaining");
  const resetAt = header(response, "x-rate-limit-reset");
  return limit === undefined || remaining === undefined || resetAt === undefined
    ? undefined
    : { limit, remaining, resetAt };
};

const refuse = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
  response.text.pipe(
    Effect.orElseSucceed(() => ""),
    Effect.flatMap((text) =>
      Effect.fail(
        new XApiError({
          operation,
          status: response.status,
          code: problemCode(text),
          message: text.slice(0, 500),
        }),
      ),
    ),
  );

const expect =
  <S extends Schema.Top>(operation: string, schema: S, status = 200) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    response.status === status
      ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(
          Effect.mapError(
            (error) =>
              new XApiError({
                operation,
                status: response.status,
                code: null,
                message: String(error),
              }),
          ),
        )
      : refuse(operation, response);

export const eventFields = {
  max_results: "100",
  event_types: "MessageCreate",
  "dm_event.fields": "id,event_type,text,sender_id,dm_conversation_id,created_at,attachments",
  expansions: "attachments.media_keys",
  "media.fields": "media_key,type,url,preview_image_url,variants",
};

export const eventsPage = (account: Accounts.Account, paginationToken: string | undefined) =>
  account.http
    .execute(
      HttpClientRequest.get(`${xApi}/2/dm_events`).pipe(
        HttpClientRequest.setUrlParams(
          paginationToken === undefined
            ? eventFields
            : { ...eventFields, pagination_token: paginationToken },
        ),
      ),
    )
    .pipe(
      Effect.flatMap((response): Effect.Effect<PageOutcome, XApiError> =>
        response.status === 429
          ? Clock.currentTimeMillis.pipe(
              Effect.map((now) => ({
                kind: "limited" as const,
                resetAt: rateLimitOf(response)?.resetAt ?? Math.ceil(now / 1000) + 900,
              })),
            )
          : expect(
              "list direct messages",
              EventsPage,
            )(response).pipe(
              Effect.map((page) => ({ kind: "page", page, rate: rateLimitOf(response) })),
            ),
      ),
    );

export const me = (account: Accounts.Account) =>
  account.http.get(`${xApi}/2/users/me`).pipe(
    Effect.flatMap(expect("read the X account", Me)),
    Effect.map((body) => body.data),
  );

export const send = (account: Accounts.Account, participantId: string, text: string) =>
  account.http
    .execute(
      HttpClientRequest.post(
        `${xApi}/2/dm_conversations/with/${encodeURIComponent(participantId)}/messages`,
      ).pipe(HttpClientRequest.bodyJsonUnsafe({ text })),
    )
    .pipe(
      Effect.flatMap(expect("send a direct message", Sent, 201)),
      Effect.map((body) => body.data),
    );

export const mediaAddress = (sourceUrl: string) => {
  const parts = new URL(sourceUrl).pathname.split("/").filter((part) => part !== "");
  const [dmId, mediaId, resourceId] = parts.slice(-3);
  return `${xApi}/2/dm_conversations/media/${dmId}/${mediaId}/${resourceId}`;
};

export const downloadMedia = (account: Accounts.Account, sourceUrl: string) =>
  account.http
    .get(mediaAddress(sourceUrl))
    .pipe(
      Effect.flatMap((response) =>
        response.status === 200
          ? Effect.succeed(response)
          : refuse("download an attachment", response),
      ),
    );

export const webhooks = (app: Accounts.Account) =>
  app.http.get(`${xApi}/2/webhooks`).pipe(
    Effect.flatMap(expect("list webhooks", Webhooks)),
    Effect.map((body) => body.data ?? []),
  );

export const createWebhook = (app: Accounts.Account, url: string) =>
  app.http
    .execute(
      HttpClientRequest.post(`${xApi}/2/webhooks`).pipe(HttpClientRequest.bodyJsonUnsafe({ url })),
    )
    .pipe(
      Effect.flatMap(expect("register the webhook", CreatedWebhook)),
      Effect.map((body) => body.data),
    );

export const directMessageEvents = ["dm.received", "dm.sent"] as const;

export const subscribe = (
  account: Accounts.Account,
  input: { readonly webhookId: string; readonly xUserId: string; readonly eventType: string },
) =>
  account.http
    .execute(
      HttpClientRequest.post(`${xApi}/2/activity/subscriptions`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          event_type: input.eventType,
          filter: { user_id: input.xUserId },
          webhook_id: input.webhookId,
          tag: `x-direct-messages:${input.xUserId}`,
        }),
      ),
    )
    .pipe(
      Effect.flatMap(expect("subscribe to direct messages", CreatedSubscription)),
      Effect.map((body) => body.data.subscription),
    );

export const unsubscribe = (account: Accounts.Account, subscriptionId: string) =>
  account.http
    .del(`${xApi}/2/activity/subscriptions/${encodeURIComponent(subscriptionId)}`)
    .pipe(
      Effect.flatMap((response) =>
        response.status === 200 || response.status === 404
          ? Effect.void
          : refuse("unsubscribe from direct messages", response),
      ),
    );
