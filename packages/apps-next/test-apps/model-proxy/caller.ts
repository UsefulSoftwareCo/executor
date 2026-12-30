import { Effect, Redacted, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { settings } from "./accounts.ts";

export class NotAllowed extends Schema.TaggedError<NotAllowed>()("NotAllowed", {
  reason: Schema.Literals(["missing", "incorrect", "signed out"]),
  message: Schema.String,
}) {}

const sameKey = (expected: string, given: string) => {
  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(given);
  let difference = a.length ^ b.length;
  for (let index = 0; index < a.length; index++) difference |= a[index]! ^ (b[index] ?? 0);
  return difference === 0;
};

export const masked = (key: string) =>
  key.length <= 12 ? key : `${key.slice(0, 8)}${"*".repeat(key.length - 12)}${key.slice(-4)}`;

export const presentedKey = (request: HttpServerRequest.HttpServerRequest) =>
  /^Bearer\s+(.+)$/iu.exec(request.headers["authorization"] ?? "")?.[1]?.trim() ?? "";

export const allowed = (presented: string) =>
  Effect.gen(function* () {
    const key = Redacted.value(yield* settings.PROXY_KEY);
    if (presented === "")
      return yield* new NotAllowed({
        reason: "missing",
        message:
          "You didn't provide an API key. You need to provide your API key in an Authorization header using Bearer auth (i.e. Authorization: Bearer YOUR_KEY).",
      });
    if (!sameKey(key, presented))
      return yield* new NotAllowed({
        reason: "incorrect",
        message: `Incorrect API key provided: ${masked(presented)}. Ask whoever runs this proxy for its key.`,
      });
  });

export const refusal = (error: NotAllowed) =>
  HttpServerResponse.jsonUnsafe(
    error.reason === "incorrect"
      ? {
          error: {
            message: error.message,
            type: "invalid_request_error",
            code: "invalid_api_key",
            param: null,
          },
          status: 401,
        }
      : {
          error: { message: error.message, type: "invalid_request_error", param: null, code: null },
        },
    { status: 401 },
  );
