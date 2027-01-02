import {
  InsufficientScopeError,
  SdkError,
  SdkHttpError,
  StreamableHTTPClientTransport as RelayUpstreamTransport,
} from "@modelcontextprotocol/client";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  type JSONRPCErrorResponse,
  type JSONRPCMessage,
  type JSONRPCRequest,
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
} from "@modelcontextprotocol/sdk/types.js";
import { Console, Effect, Option, Schema } from "effect";
import { AppClientError, HostRequestFailed, ToolsSignInRequired } from "../client-error.ts";
import { authorizedFetch, refusedRequest, unansweredRequest } from "./host-request.ts";
import type { ToolsTarget } from "./hosts.ts";

const relayFailure = <E>(
  target: ToolsTarget<E>,
  failures: ReadonlyArray<unknown>,
  error: unknown,
) =>
  refusedRequest(target, failures, {
    status:
      error instanceof SdkHttpError
        ? error.status
        : error instanceof InsufficientScopeError
          ? 403
          : undefined,
    unreadable: error instanceof SdkError,
  }) ?? unansweredRequest(target);

export const relayInstructions =
  "The `executor` CLI is available in this shell and reaches these same tools: `executor search`, `describe`, `call`, `execute`, `resume` and `skills`. For a large result, prefer `executor call` or `executor execute` with its output redirected to a file, for example `executor execute --file program.js > result.json`, then read only the parts you need.";

const InitializeResult = Schema.Struct({
  protocolVersion: Schema.String,
  instructions: Schema.optional(Schema.String),
});
const DiscoverResult = Schema.Struct({ instructions: Schema.optional(Schema.String) });

const withRelayInstructions = (instructions: string | undefined, profile: string | undefined) =>
  [
    instructions,
    relayInstructions,
    ...(profile === undefined
      ? []
      : [`Pass --profile ${profile} to these CLI commands to use this MCP server's sign-in.`]),
  ]
    .filter(Boolean)
    .join("\n\n");

const Stateless = Schema.Struct({
  params: Schema.Struct({
    _meta: Schema.Struct({ "io.modelcontextprotocol/protocolVersion": Schema.String }),
  }),
});
const Cancellation = Schema.Struct({
  method: Schema.Literal("notifications/cancelled"),
  params: Schema.Struct({ requestId: Schema.Union([Schema.String, Schema.Number]) }),
});
const decodeJsonBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const hostAnswer = (error: unknown, id: string | number) => {
  if (!(error instanceof SdkHttpError) || error.status === 401 || error.status === 403)
    return Option.none();
  const text = error.data["text"];
  return (typeof text === "string" ? decodeJsonBody(text) : Option.none()).pipe(
    Option.filter(
      (body): body is JSONRPCErrorResponse => isJSONRPCErrorResponse(body) && body.id === id,
    ),
  );
};

const relayRefusal = (failure: unknown) => {
  if (Schema.is(ToolsSignInRequired)(failure)) {
    const profile = failure.profile === undefined ? "" : ` --profile ${failure.profile}`;
    return `Executor refused this CLI's sign-in. Run \`executor login${profile}\` in a terminal, then restart this MCP server.`;
  }
  if (Schema.is(AppClientError)(failure)) return "Executor refused this request (HTTP 403).";
  if (Schema.is(HostRequestFailed)(failure))
    return failure.reason === "network"
      ? "Executor did not answer. Check that it is running and reachable, then retry."
      : failure.reason === "response"
        ? "Executor's answer could not be read; this CLI and Executor may be different releases."
        : `Executor answered HTTP ${failure.status ?? "error"}.`;
  return "Executor did not answer this request.";
};

const sessionForgotten = (error: unknown) => error instanceof SdkHttpError && error.status === 404;

const reinitializeTimeoutMs = 60_000;

class ReinitializeFailed extends Error {}

export const relay = <E>(target: ToolsTarget<E>) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<never>();
    const report = (message: string) => Effect.runForkWith(services)(Console.error(message));
    const failures: Array<unknown> = [];
    const open = () =>
      new RelayUpstreamTransport(new URL(target.url), {
        fetch: authorizedFetch(target, failures),
      });
    let upstream = open();
    yield* Effect.addFinalizer(() => Effect.promise(() => upstream.close()));
    const downstream = yield* Effect.acquireRelease(
      Effect.sync(() => new StdioServerTransport()),
      (transport) => Effect.promise(() => transport.close()),
    );
    yield* Effect.callback<void>((resume) => {
      const instructing = new Map<string | number, "initialize" | "server/discover">();
      let initialize: JSONRPCRequest | undefined;
      const reinitializing = new Map<string, (message: JSONRPCMessage) => void>();
      let reinitializations = 0;
      let reopening: Promise<void> | undefined;
      const stateless = new Map<string | number, AbortController>();

      const wire = (transport: RelayUpstreamTransport) => {
        transport.onmessage = (message) => {
          if (
            (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) &&
            typeof message.id === "string"
          ) {
            const answer = reinitializing.get(message.id);
            if (answer !== undefined) return answer(message);
          }
          if (isJSONRPCErrorResponse(message) && message.id !== undefined) {
            instructing.delete(message.id);
            stateless.delete(message.id);
          }
          if (isJSONRPCResultResponse(message)) stateless.delete(message.id);
          let forwarded: JSONRPCMessage = message;
          const answered = isJSONRPCResultResponse(message)
            ? instructing.get(message.id)
            : undefined;
          if (isJSONRPCResultResponse(message) && answered !== undefined) {
            instructing.delete(message.id);
            const instructions =
              answered === "initialize"
                ? Option.map(
                    Schema.decodeUnknownOption(InitializeResult)(message.result),
                    (initialized) => {
                      transport.setProtocolVersion(initialized.protocolVersion);
                      return initialized.instructions;
                    },
                  )
                : Option.map(
                    Schema.decodeUnknownOption(DiscoverResult)(message.result),
                    (discovered) => discovered.instructions,
                  );
            if (Option.isSome(instructions))
              forwarded = {
                ...message,
                result: {
                  ...message.result,
                  instructions: withRelayInstructions(instructions.value, target.profile),
                },
              };
          }
          downstream.send(forwarded).catch(() => resume(Effect.void));
        };
        transport.onerror = (error) => {
          if (transport !== upstream || sessionForgotten(error)) return;
          report(`executor mcp: ${relayRefusal(relayFailure(target, failures.slice(), error))}`);
        };
      };

      const reopen = (lost: RelayUpstreamTransport, original: JSONRPCRequest) => {
        if (upstream !== lost) return Promise.resolve();
        reopening ??= (async () => {
          const fresh = open();
          wire(fresh);
          await fresh.start();
          const id = `executor-mcp-relay-initialize-${++reinitializations}`;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const answered = new Promise<JSONRPCMessage>((resolve, reject) => {
            reinitializing.set(id, resolve);
            timer = setTimeout(
              () => reject(new ReinitializeFailed("The host did not answer initialize.")),
              reinitializeTimeoutMs,
            );
          });
          try {
            await fresh.send({ ...original, id });
            const answer = await answered;
            const initialized = isJSONRPCResultResponse(answer)
              ? Schema.decodeUnknownOption(InitializeResult)(answer.result)
              : Option.none();
            if (Option.isNone(initialized))
              throw new ReinitializeFailed("The host refused initialize.");
            fresh.setProtocolVersion(initialized.value.protocolVersion);
            await fresh.send({ jsonrpc: "2.0", method: "notifications/initialized" });
          } catch (error) {
            await fresh.close();
            throw error;
          } finally {
            clearTimeout(timer);
            reinitializing.delete(id);
          }
          upstream = fresh;
          await lost.close();
        })().finally(() => {
          reopening = undefined;
        });
        return reopening;
      };

      const forward = async (message: JSONRPCMessage, cancelled?: AbortSignal) => {
        const via = upstream;
        try {
          await via.send(
            message,
            cancelled === undefined ? undefined : { requestSignal: cancelled },
          );
        } catch (error) {
          const original = initialize;
          if (
            !sessionForgotten(error) ||
            via.sessionId === undefined ||
            original === undefined ||
            !isJSONRPCRequest(message) ||
            message.method === "initialize"
          )
            throw error;
          failures.splice(0);
          await reopen(via, original);
          await upstream.send(message);
        }
      };

      wire(upstream);
      downstream.onmessage = (message) => {
        if (
          isJSONRPCRequest(message) &&
          (message.method === "initialize" || message.method === "server/discover")
        )
          instructing.set(message.id, message.method);
        if (isJSONRPCRequest(message) && message.method === "initialize") initialize = message;
        if (Schema.is(Cancellation)(message)) {
          const cancelled = stateless.get(message.params.requestId);
          stateless.delete(message.params.requestId);
          cancelled?.abort();
          if (cancelled !== undefined || Schema.is(Stateless)(message)) return;
        }
        const request =
          isJSONRPCRequest(message) && Schema.is(Stateless)(message)
            ? new AbortController()
            : undefined;
        if (request !== undefined && isJSONRPCRequest(message)) stateless.set(message.id, request);
        forward(message, request?.signal).catch((error: unknown) => {
          if (request?.signal.aborted === true) return;
          const refusal =
            error instanceof ReinitializeFailed
              ? `Executor no longer knows this MCP session, and opening a new one failed: ${error.message}`
              : relayRefusal(relayFailure(target, failures.splice(0), error));
          if (!isJSONRPCRequest(message)) {
            report(`executor mcp: ${refusal}`);
            return;
          }
          stateless.delete(message.id);
          instructing.delete(message.id);
          const refused: JSONRPCErrorResponse = {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: refusal },
          };
          return downstream.send(
            request === undefined
              ? refused
              : Option.getOrElse(hostAnswer(error, message.id), () => refused),
          );
        });
      };
      downstream.onerror = () => resume(Effect.void);
      downstream.onclose = () => resume(Effect.void);
      process.stdin.once("end", () => resume(Effect.void));
      upstream
        .start()
        .then(() => downstream.start())
        .catch(() => resume(Effect.void));
    });
  }).pipe(Effect.scoped);
