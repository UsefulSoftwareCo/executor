import { Effect, Schema } from "effect";
import { McpSchema, type McpServer } from "effect/ai";

export type EventsMethod = "events/subscribe" | "events/unsubscribe";

export type AppEventsAnswer = Pick<McpServer.EventsHandler, "subscribe" | "unsubscribe">;

export const eventsMethodOf = (request: Request): EventsMethod | undefined => {
  if (request.method !== "POST") return undefined;
  const method = request.headers.get("mcp-method");
  return method === "events/subscribe" || method === "events/unsubscribe" ? method : undefined;
};

const Rpc = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const reply = (id: unknown, body: Record<string, unknown>) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: id ?? null, ...body }), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const failure = (id: unknown, error: McpSchema.McpErrorBase) =>
  reply(id, {
    error: {
      code: error.code,
      message: error.message,
      ...(error.data === undefined ? {} : { data: error.data }),
    },
  });

export const answerAppEvents = (
  request: Request,
  method: EventsMethod,
  slug: string,
  answer: AppEventsAnswer | undefined,
  refused: string,
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const text = yield* Effect.promise(() => request.text());
    const rpc = Schema.decodeUnknownOption(Schema.fromJsonString(Rpc))(text);
    const id = rpc._tag === "Some" ? rpc.value.id : null;
    if (answer === undefined)
      return failure(
        id,
        new McpSchema.McpErrorBase({
          code: McpSchema.INVALID_REQUEST_ERROR_CODE,
          message: refused,
        }),
      );
    const params = rpc._tag === "Some" ? (rpc.value.params ?? {}) : {};
    const name = typeof params.name === "string" ? `${slug}.${params.name}` : params.name;
    const named = { ...params, name };
    if (method === "events/subscribe") {
      const decoded = Schema.decodeUnknownOption(McpSchema.SubscribeEventParams)(named);
      if (decoded._tag === "None")
        return failure(
          id,
          new McpSchema.McpErrorBase({
            code: McpSchema.INVALID_PARAMS_ERROR_CODE,
            message: "events/subscribe needs a name and a webhook delivery",
          }),
        );
      return yield* answer.subscribe(decoded.value).pipe(
        Effect.map((result) => reply(id, { result })),
        Effect.catch((error) => Effect.succeed(failure(id, error))),
      );
    }
    const decoded = Schema.decodeUnknownOption(McpSchema.UnsubscribeEventParams)(named);
    if (decoded._tag === "None")
      return failure(
        id,
        new McpSchema.McpErrorBase({
          code: McpSchema.INVALID_PARAMS_ERROR_CODE,
          message: "events/unsubscribe needs a name and a webhook delivery",
        }),
      );
    return yield* answer.unsubscribe(decoded.value).pipe(
      Effect.map(() => reply(id, { result: {} })),
      Effect.catch((error) => Effect.succeed(failure(id, error))),
    );
  });
