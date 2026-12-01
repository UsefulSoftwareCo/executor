import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/http-api";
import { Arrival } from "./arrival.ts";
import { Conversation, Message } from "./cache.ts";

export const SendPayload = Schema.Struct({
  participant_id: Schema.String.check(Schema.isMinLength(1)),
  text: Schema.String.check(Schema.isMinLength(1)),
});

export const Sent = Schema.Struct({ conversation_id: Schema.String, event_id: Schema.String });

export class NotLinked extends Schema.TaggedError<NotLinked>()(
  "NotLinked",
  {
    url: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {}

export class Upstream extends Schema.TaggedError<Upstream>()(
  "Upstream",
  {
    message: Schema.String,
  },
  { httpApiStatus: 502 },
) {}

export class MessagesGroup extends HttpApiGroup.make("messages").add(
  HttpApiEndpoint.get("conversations", "/api/conversations", {
    success: Schema.Array(Conversation),
    error: [HttpApiError.Unauthorized, NotLinked, Upstream],
  }),
  HttpApiEndpoint.get("thread", "/api/conversations/:id/messages", {
    params: { id: Schema.String },
    success: Schema.Array(Message),
    error: [HttpApiError.Unauthorized, NotLinked, Upstream],
  }),
  HttpApiEndpoint.get("arrival", "/api/arrival", {
    success: Arrival,
    error: [HttpApiError.Unauthorized],
  }),
  HttpApiEndpoint.post("send", "/api/messages", {
    payload: SendPayload,
    success: Sent,
    error: [HttpApiError.Unauthorized, NotLinked, Upstream],
  }),
) {}

export class Api extends HttpApi.make("x-direct-messages").add(MessagesGroup) {}
