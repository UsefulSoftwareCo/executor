import { annotateRequestSpan } from "@executor-js/telemetry/http";
import { RecordedMessage } from "@executor-js/utils/recorded-message";
import {
  authRequestTooLarge,
  isBodyTooLarge,
  requestBodyLimits,
  toWebWithin,
} from "@executor-js/utils/request-body";
import { Effect, Result, Schema } from "effect";
import { HttpServerError, HttpServerResponse } from "effect/http";
import { clientLeftStatus, endedWithClient } from "./client-left.ts";
import { recordAuthError } from "./recorded-auth-error.ts";

class AuthRequestUnread extends Schema.TaggedError<AuthRequestUnread>()("AuthRequestUnread", {
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return "The body of a sign-in request could not be read";
  }
  get [RecordedMessage]() {
    return this.message;
  }
}

// external: Effect answers an unread body with 400, as if the client had sent a bad one.
const readFailure = (error: unknown) =>
  HttpServerError.isHttpServerError(error) ? error.reason.cause : error;

export const withAuthRequest = <E, R>(
  handle: (request: Request) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
    const read = yield* Effect.result(toWebWithin(requestBodyLimits.auth));
    if (Result.isSuccess(read)) return yield* handle(read.success);
    if (isBodyTooLarge(read.failure)) return authRequestTooLarge();
    const cause = readFailure(read.failure);
    if (!endedWithClient(cause)) {
      yield* recordAuthError(cause);
      return yield* Effect.die(new AuthRequestUnread({ cause }));
    }
    yield* annotateRequestSpan({ "auth.client_left": "sending" });
    return HttpServerResponse.empty({ status: clientLeftStatus });
  });
