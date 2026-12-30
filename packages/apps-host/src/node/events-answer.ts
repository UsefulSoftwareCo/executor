import { ByteSize, Effect, Option, Result, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { HttpIncomingMessage, type HttpServerError, HttpServerRequest } from "effect/http";
import { refusedEventsBodyBytes } from "../contracts/limits.ts";

export type EventsMethod = "events/subscribe" | "events/unsubscribe";

export const eventsMethodOf = (request: Request): EventsMethod | undefined => {
  if (request.method !== "POST") return undefined;
  const method = request.headers.get("mcp-method");
  return method === "events/subscribe" || method === "events/unsubscribe" ? method : undefined;
};

const Rpc = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
});

const isBodyTooLarge = (error: HttpServerError.HttpServerError) =>
  error.reason._tag === "RequestParseError" && error.reason.reason === "BodyTooLarge";

export const refuseAppEvents = (request: Request, message: string): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const read = yield* HttpServerRequest.fromWeb(request).text.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(refusedEventsBodyBytes),
      ),
      Effect.result,
    );
    if (Result.isFailure(read) && !isBodyTooLarge(read.failure))
      return yield* Effect.die(read.failure);
    const rpc = Result.isSuccess(read)
      ? Schema.decodeUnknownOption(Schema.fromJsonString(Rpc))(read.success)
      : Option.none();
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: Option.isSome(rpc) ? (rpc.value.id ?? null) : null,
        error: { code: McpSchema.INVALID_REQUEST_ERROR_CODE, message },
      }),
      {
        status: Result.isSuccess(read) ? 200 : 413,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      },
    );
  });
