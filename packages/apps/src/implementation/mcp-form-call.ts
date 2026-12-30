import { owned } from "@executor-js/telemetry";
import { Effect, Option, Schema, Stream } from "effect";
import { Base64, Sse } from "effect/encoding";
import { McpError, type McpConnection, type McpToolContext } from "../contracts/mcp.ts";
import type { NetworkRefused } from "../contracts/network.ts";
import type { ProviderError } from "../contracts/provider-error.ts";
import { JsonObject } from "../contracts/schema.ts";
import { answerForm, callBudget, mcpToolResult } from "./mcp-call.ts";
import { statedUpstream } from "./upstream-error.ts";

const protocolVersion = "2026-07-28";
const maxFormRounds = 10;
const maxMessageBytes = 16 * 1024 * 1024;

/** MCP 2026-07-28 encodes header values that HTTP would reject or trim. */
const headerValue = (value: string) =>
  /^[\x20-\x7e]*$/u.test(value) &&
  value.trim() === value &&
  !(value.startsWith("=?base64?") && value.endsWith("?="))
    ? value
    : `=?base64?${Base64.encode(value)}?=`;

const Reply = Schema.Struct({
  id: Schema.String,
  result: Schema.optionalKey(JsonObject),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Int, message: Schema.String })),
});
const InputRequired = Schema.Struct({
  resultType: Schema.Literal("input_required"),
  inputRequests: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ method: Schema.Literal("elicitation/create"), params: JsonObject }),
    ),
  ),
  requestState: Schema.optionalKey(Schema.String),
});

const invalid = () => new McpError({ phase: "call", reason: "invalid_response" });

/**
 * Whether a server refused a call unrun because the request did not say its client can show forms
 * (`MissingRequiredClientCapability`). Servers without sessions forget what `initialize` declared.
 */
export const needsFormsPerRequest = (error: unknown) =>
  Schema.is(McpError)(error) && error.phase === "call" && error.upstream?.code === -32021;

const replyOf = (response: Response, id: string) =>
  Effect.gen(function* () {
    const media = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (media !== "text/event-stream")
      // oxlint-disable-next-line executor/authored-code-through-adapter -- Response.json
      return yield* Effect.tryPromise({ try: () => response.json(), catch: invalid }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Reply)),
        Effect.mapError(invalid),
        Effect.filterOrFail((reply) => reply.id === id, invalid),
      );
    const stream = response.body;
    if (stream === null) return yield* invalid();
    const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply));
    // oxlint-disable-next-line executor/authored-code-through-adapter -- the remote server's response body
    const reply = yield* Stream.fromReadableStream({
      evaluate: () => stream,
      onError: invalid,
    }).pipe(
      Stream.decodeText,
      Stream.pipeThroughChannel(Sse.decode({ maxEventSize: maxMessageBytes })),
      Stream.map((event) =>
        decodeReply(event.data).pipe(Option.filter((message) => message.id === id)),
      ),
      Stream.filter(Option.isSome),
      Stream.runHead,
      Effect.mapError(invalid),
    );
    return yield* Option.match(Option.flatten(reply), {
      onNone: () => Effect.fail(invalid()),
      onSome: Effect.succeed,
    });
  });

/**
 * One call over MCP 2026-07-28, which names the client's capabilities in every request and asks
 * for input in the call's result. Each round sends the answers the last one asked for; a round that
 * fails is never sent again.
 */
export const mcpFormCall = (
  connection: McpConnection,
  post: (
    headers: Readonly<Record<string, string>>,
    body: string,
  ) => Effect.Effect<Response, McpError | ProviderError | NetworkRefused>,
  name: string,
  input: JsonObject,
  context: McpToolContext,
) =>
  Effect.gen(function* () {
    const budget = yield* callBudget(connection.timeoutMs);
    const round = (answers: object) =>
      Effect.gen(function* () {
        const id = crypto.randomUUID();
        const response = yield* post(
          {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": protocolVersion,
            "mcp-method": "tools/call",
            "mcp-name": headerValue(name),
          },
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: {
              name,
              arguments: input,
              ...answers,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": protocolVersion,
                "io.modelcontextprotocol/clientInfo": { name: "executor-apps", version: "0.1.0" },
                "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
              },
            },
          }),
        );
        const { result, error } = yield* replyOf(response, id);
        if (error !== undefined)
          return yield* new McpError({
            phase: "call",
            reason: "request",
            upstream: statedUpstream(error.code, error.message),
          });
        return result === undefined ? yield* invalid() : result;
      }).pipe(
        owned("upstream", "provider.mcp.request", {
          kind: "client",
          attributes: {
            "rpc.system.name": "jsonrpc",
            "rpc.method": "tools/call",
            "mcp.tool.name": name,
          },
        }),
      );
    const exchange = Effect.gen(function* () {
      let answers = {};
      for (let sent = 0; sent < maxFormRounds; sent++) {
        const { resultType, ...result } = yield* round(answers);
        if (resultType !== "input_required") return yield* mcpToolResult(result);
        const { inputRequests = {}, requestState } = yield* Schema.decodeUnknownEffect(
          InputRequired,
        )({ resultType, ...result }).pipe(Effect.mapError(invalid));
        const inputResponses = yield* Effect.forEach(
          Object.entries(inputRequests),
          ([key, { params }]) =>
            answerForm(context, budget, { mode: "form", ...params }).pipe(
              Effect.map((answer) => [key, answer] as const),
            ),
        );
        answers = {
          ...(inputResponses.length === 0
            ? {}
            : { inputResponses: Object.fromEntries(inputResponses) }),
          ...(requestState === undefined ? {} : { requestState }),
        };
      }
      return yield* invalid();
    });
    return yield* exchange.pipe(Effect.raceFirst(budget.expired));
  });
