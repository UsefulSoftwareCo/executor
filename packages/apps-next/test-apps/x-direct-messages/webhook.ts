import { Access } from "apps";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { settings } from "./accounts.ts";
import { oneToOneConversation, ownersOfXUser, storeEvents } from "./cache.ts";
import { sameSignature, xSignature } from "./signature.ts";
import { fetchUnstoredMedia } from "./sync.ts";
import type { DmEvent, Media } from "./x-api.ts";

export const webhookPath = "/webhooks/x";

export const access = Access.declare({ public: [webhookPath] });

const signatureHeader = "x-twitter-webhooks-signature-oauth2";

const MessageCreate = Schema.Struct({
  type: Schema.String,
  id: Schema.String,
  created_timestamp: Schema.String,
  message_create: Schema.Struct({
    target: Schema.Struct({ recipient_id: Schema.String }),
    sender_id: Schema.String,
    message_data: Schema.Struct({
      text: Schema.optionalKey(Schema.String),
      attachment: Schema.optionalKey(
        Schema.Struct({
          type: Schema.String,
          media: Schema.Struct({
            id_str: Schema.String,
            media_url_https: Schema.String,
            type: Schema.String,
          }),
        }),
      ),
    }),
  }),
});

const Delivery = Schema.Struct({
  data: Schema.Struct({
    event_type: Schema.String,
    filter: Schema.Struct({ user_id: Schema.String }),
    payload: Schema.Struct({
      direct_message_events: Schema.optionalKey(Schema.Array(MessageCreate)),
    }),
  }),
});

const decodeDelivery = Schema.decodeUnknownEffect(Schema.fromJsonString(Delivery));

const mediaKeyPrefix: Readonly<Record<string, string>> = {
  photo: "3",
  video: "7",
  animated_gif: "16",
};

export const fromDelivery = (event: typeof MessageCreate.Type) => {
  const attachment = event.message_create.message_data.attachment?.media;
  const mediaKey =
    attachment === undefined
      ? undefined
      : `${mediaKeyPrefix[attachment.type] ?? "3"}_${attachment.id_str}`;
  const dmEvent: DmEvent = {
    id: event.id,
    event_type: "MessageCreate",
    sender_id: event.message_create.sender_id,
    dm_conversation_id: oneToOneConversation(
      event.message_create.sender_id,
      event.message_create.target.recipient_id,
    ),
    created_at: new Date(Number(event.created_timestamp)).toISOString(),
    ...(event.message_create.message_data.text === undefined
      ? {}
      : { text: event.message_create.message_data.text }),
    ...(mediaKey === undefined ? {} : { attachments: { media_keys: [mediaKey] } }),
  };
  const media: ReadonlyArray<Media> =
    attachment === undefined || mediaKey === undefined
      ? []
      : [{ media_key: mediaKey, type: attachment.type, url: attachment.media_url_https }];
  return { dmEvent, media };
};

const challenge = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const token = new URL(request.url, "http://app").searchParams.get("crc_token");
  if (token === null || token === "")
    return HttpServerResponse.text("crc_token is required", { status: 400 });
  const secret = yield* settings.X_CLIENT_SECRET;
  return HttpServerResponse.jsonUnsafe({ response_token: yield* xSignature(secret, token) });
});

const receive = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const body = yield* request.text;
  const given = request.headers[signatureHeader];
  const secret = yield* settings.X_CLIENT_SECRET;
  if (given === undefined || !sameSignature(yield* xSignature(secret, body), given))
    return HttpServerResponse.text("invalid signature", { status: 401 });
  const delivery = yield* decodeDelivery(body).pipe(Effect.option);
  if (delivery._tag === "None") return HttpServerResponse.text("not a delivery", { status: 400 });
  const { event_type, filter, payload } = delivery.value.data;
  if (event_type !== "dm.received" && event_type !== "dm.sent")
    return HttpServerResponse.text("ignored");
  const converted = (payload.direct_message_events ?? [])
    .filter((event) => event.type === "message_create")
    .map(fromDelivery);
  for (const ownerId of yield* ownersOfXUser(filter.user_id)) {
    yield* storeEvents(
      ownerId,
      filter.user_id,
      converted.map((entry) => entry.dmEvent),
      converted.flatMap((entry) => entry.media),
    );
    yield* fetchUnstoredMedia(ownerId);
  }
  return HttpServerResponse.text("ok");
});

export const WebhookRoutes = Layer.mergeAll(
  HttpRouter.add("GET", webhookPath, challenge.pipe(Effect.orDie)),
  HttpRouter.add("POST", webhookPath, receive.pipe(Effect.orDie)),
);
