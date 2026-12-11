import { Effect, Schema } from "effect";
import { McpSchema } from "effect/ai";

export type EventsMethod = "events/subscribe" | "events/unsubscribe";

export const eventsMethodOf = (request: Request): EventsMethod | undefined => {
  if (request.method !== "POST") return undefined;
  const method = request.headers.get("mcp-method");
  return method === "events/subscribe" || method === "events/unsubscribe" ? method : undefined;
};

const Rpc = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
});

export const refuseAppEvents = (request: Request, message: string): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const text = yield* Effect.promise(() => request.text());
    const rpc = Schema.decodeUnknownOption(Schema.fromJsonString(Rpc))(text);
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: rpc._tag === "Some" ? (rpc.value.id ?? null) : null,
        error: { code: McpSchema.INVALID_REQUEST_ERROR_CODE, message },
      }),
      { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } },
    );
  });
