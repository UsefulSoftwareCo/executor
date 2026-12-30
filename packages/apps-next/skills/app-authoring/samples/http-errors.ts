import { Effect, Layer, Schema } from "effect";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
} from "effect/http-api";

// #region http-errors
// Each error as its own member of an array: each keeps its own status (401, 503).
const Inbox = HttpApiEndpoint.get("inbox", "/api/inbox", {
  success: Schema.Array(Schema.String),
  error: [HttpApiError.Unauthorized, HttpApiError.ServiceUnavailable],
});

// Not this: one Schema.Union as the error. Effect answers every member of it with 500, keeping
// the member's body, because the union as a whole has no one status.
const InboxWrong = HttpApiEndpoint.get("inboxWrong", "/api/inbox-wrong", {
  success: Schema.Array(Schema.String),
  error: Schema.Union([HttpApiError.Unauthorized, HttpApiError.ServiceUnavailable]),
});
// #endregion http-errors

class Mail extends HttpApiGroup.make("mail").add(Inbox).add(InboxWrong) {}
class Api extends HttpApi.make("mail").add(Mail) {}

const MailLive = HttpApiBuilder.group(Api, "mail", (handlers) =>
  handlers
    .handle("inbox", () => Effect.fail(new HttpApiError.Unauthorized({})))
    .handle("inboxWrong", () => Effect.fail(new HttpApiError.Unauthorized({}))),
);

const ApiLive = HttpApiBuilder.layer(Api).pipe(Layer.provide(MailLive));

export const app = Layer.mergeAll(ApiLive);
