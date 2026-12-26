import { httpProviderError, accountProviderError, providerErrorDetail } from "./provider-error.ts";
import { ProviderError } from "../contracts/provider-error.ts";
import type { UpstreamError } from "../contracts/failure.ts";
import { bodyUpstreamError } from "./upstream-error.ts";
/** Official MCP transports at an Effect boundary. Connections belong to one operation. */
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  CallToolResultSchema,
  ErrorCode,
  type JSONRPCMessage,
  JSONRPCMessageSchema,
  McpError as ProtocolError,
  type RequestId,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { SSEClientTransport, SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  fetchWithinOrigin,
  type FetchLike,
  type Transport,
  type TransportSendOptions,
} from "@modelcontextprotocol/sdk/shared/transport.js";
import { mediaTypeEssence } from "@modelcontextprotocol/sdk/shared/mediaType.js";
import { captureTelemetry, owned, traceHeaders } from "@executor-js/telemetry";
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  Match,
  Option,
  Predicate,
  Redacted,
  Ref,
  Schema,
} from "effect";
import {
  defaultMcpClientLimits,
  McpCredentialsUnverified,
  McpError,
  McpHealthInput,
  mcpHealthReserveMs,
  McpToolsOptions,
  type McpToolContext,
  type McpConnection,
  type McpHealthCheck,
  type McpHealthOptions,
} from "../contracts/mcp.ts";
import { adaptMcpTools } from "./mcp-tools.ts";
import { AfterReply } from "../contracts/host.ts";
import {
  NetworkRefused,
  NetworkRefusedHeader,
  networkRefusalHeader,
  networkRefusalStatus,
} from "../contracts/network.ts";
import { answeredError, mcpClient, mcpJsonSchemaValidator, type McpClient } from "./mcp-client.ts";
import { mcpCall, mcpToolResult } from "./mcp-call.ts";
import { mcpFormCall, needsFormsPerRequest } from "./mcp-form-call.ts";
import type { JsonObject } from "../contracts/schema.ts";
import {
  type CachedMcpSession,
  deleteIsolateSession,
  keptSessionDigest,
  type McpSessionStore,
  McpSessionStoreService,
  readIsolateSession,
  refreshIsolateSession,
  sessionTtlMs,
  writeIsolateSession,
} from "./mcp-session.ts";

/**
 * The client rejects a body that is not JSON with a `SyntaxError`, and a message that does not
 * match the protocol's schema with a Zod error listing its `issues`.
 */
const unreadable = (error: unknown) =>
  error instanceof SyntaxError ||
  (error instanceof Error && Predicate.hasProperty(error, "issues") && Array.isArray(error.issues));

/**
 * Safe projection of client errors. Raw messages can contain credential-bearing URLs. Only a status
 * the server redirected or failed the request with is kept: the client also reports `-1` for a
 * response that is not MCP, and the `200` of a web page served where an SSE stream was expected.
 * A JSON-RPC error the server answered with, kept as `upstream`, or a closed connection, is
 * `request` without a status.
 */
const failure = (
  phase: McpError["phase"],
  error: unknown,
): McpError | ProviderError | NetworkRefused => {
  if (
    Schema.is(ProviderError)(error) ||
    Schema.is(McpError)(error) ||
    Schema.is(NetworkRefused)(error)
  )
    return error;
  const code =
    error instanceof UnauthorizedError
      ? 401
      : error instanceof StreamableHTTPError || error instanceof SseError
        ? error.code
        : undefined;
  if (code !== undefined && code >= 300 && code <= 599)
    return httpProviderError(code) ?? new McpError({ phase, reason: "request", status: code });
  const upstream = answeredError(error);
  return new McpError({
    phase,
    reason:
      code !== undefined || unreadable(error)
        ? "invalid_response"
        : error instanceof ProtocolError && error.code === ErrorCode.RequestTimeout
          ? "timeout"
          : "request",
    ...(upstream === undefined ? {} : { upstream }),
  });
};

/**
 * An error response of a session: the error its JSON body stated, if any, and whether the refused
 * request carried the session ID the server issued.
 */
interface ErrorResponse {
  readonly upstream: UpstreamError | undefined;
  readonly session: boolean;
}

/**
 * The latest error response of a session with each status. The client reports only a refused
 * request's status, and other requests of the session, such as its optional event stream, can
 * be refused meanwhile with another status.
 */
type ErrorResponses = ReadonlyMap<number, ErrorResponse>;

/** Error bodies are small: read at most this much, for at most this long. */
const errorBodyLimits = { maxBytes: 65_536, readTimeoutMs: 2_000 } as const;

/**
 * A bounded copy of a JSON error body, so the error it states can be reported and the SDK still
 * reads the same body. Other bodies are left unread; an unreadable one becomes empty.
 */
const errorBody = (response: Response) =>
  Effect.gen(function* () {
    const json = /^application\/(?:[\w.-]+\+)?json$/i.test(
      response.headers.get("content-type")?.split(";")[0]?.trim() ?? "",
    );
    const length = response.headers.get("content-length");
    if (!json || (length !== null && Number(length) > errorBodyLimits.maxBytes))
      return { body: response.body, upstream: undefined };
    // oxlint-disable-next-line executor/authored-code-through-adapter -- Response.body.getReader
    const read = yield* Effect.tryPromise({
      try: async () => {
        const reader = response.body?.getReader();
        if (!reader) return "";
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > errorBodyLimits.maxBytes) {
              await reader.cancel();
              throw new McpError({ phase: "transport", reason: "invalid_response" });
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return new TextDecoder().decode(merged);
      },
      catch: () => new McpError({ phase: "transport", reason: "invalid_response" }),
    }).pipe(Effect.timeout(errorBodyLimits.readTimeoutMs), Effect.option);
    if (Option.isNone(read)) return { body: null, upstream: undefined };
    const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(read.value);
    return {
      body: read.value,
      upstream: Option.isSome(parsed) ? bodyUpstreamError(parsed.value) : undefined,
    };
  });

const sessionRejectedPattern =
  /\b(?:invalid|unknown|expired|missing)\s+(?:mcp[- ]?)?session\b|server not initialized|session not found|no valid session/i;
const isExpiredSessionError = (
  error: unknown,
  responses: ErrorResponses,
  cached: CachedMcpSession,
): boolean => {
  if (cached.stateless || cached.sessionId === undefined) return false;
  if (!Schema.is(McpError)(error) || error.status === undefined) return false;
  const response = responses.get(error.status);
  if (response?.session !== true) return false;
  if (error.status === 404) return true;
  if (error.status === 400) {
    const upstream = error.upstream ?? response.upstream;
    const message = upstream?.message ?? "";
    return sessionRejectedPattern.test(message);
  }
  return false;
};

const uniqueRequestIds = (inner: StreamableHTTPClientTransport, sentId?: string): Transport => {
  const localToWire = new Map<RequestId, string>();
  const wireToLocal = new Map<string, RequestId>();
  let unsent = sentId;
  const wrapper: Transport = {
    setProtocolVersion: (version) => inner.setProtocolVersion(version),
    start: () => inner.start(),
    close: () => inner.close(),
    send: (message: JSONRPCMessage, options?: TransportSendOptions) => {
      const mappedOptions =
        options?.relatedRequestId !== undefined
          ? {
              ...options,
              relatedRequestId:
                localToWire.get(options.relatedRequestId) ?? options.relatedRequestId,
            }
          : options;
      if ("method" in message && "id" in message) {
        const sent = message.method === "tools/call" ? unsent : undefined;
        if (sent !== undefined) unsent = undefined;
        const wireId = sent ?? crypto.randomUUID();
        localToWire.set(message.id, wireId);
        wireToLocal.set(wireId, message.id);
        return inner.send({ ...message, id: wireId }, mappedOptions);
      }
      if (
        "method" in message &&
        message.method === "notifications/cancelled" &&
        message.params !== undefined &&
        "requestId" in message.params
      ) {
        const mapped = localToWire.get(message.params.requestId as RequestId);
        if (mapped !== undefined) {
          return inner.send(
            { ...message, params: { ...message.params, requestId: mapped } },
            mappedOptions,
          );
        }
      }
      return inner.send(message, mappedOptions);
    },
  };
  Object.defineProperty(wrapper, "sessionId", {
    enumerable: true,
    get: () => inner.sessionId,
  });
  inner.onmessage = (message: JSONRPCMessage) => {
    if (!("method" in message) && "id" in message) {
      const wireId = String(message.id);
      const localId = wireToLocal.get(wireId);
      if (localId !== undefined) {
        wireToLocal.delete(wireId);
        localToWire.delete(localId);
        wrapper.onmessage?.({ ...message, id: localId });
        return;
      }
    }
    wrapper.onmessage?.(message);
  };
  inner.onerror = (error) => {
    wrapper.onerror?.(error);
  };
  inner.onclose = () => {
    wrapper.onclose?.();
  };
  return wrapper;
};

const rawMcpFetch = (target: URL, init: RequestInit): Promise<Response> =>
  globalThis.fetch(target, init);

interface SentCall {
  readonly id: string;
  readonly response: Response;
}

const answering = (fetch: FetchLike, sent: SentCall): FetchLike => {
  const pending: { response: Response | undefined } = { response: sent.response };
  const marker = JSON.stringify(sent.id);
  return (url, init) => {
    const response = pending.response;
    const body = init?.body;
    if (
      response !== undefined &&
      (init?.method ?? "GET").toUpperCase() === "POST" &&
      typeof body === "string" &&
      body.includes(`"method":"tools/call"`) &&
      body.includes(marker)
    ) {
      pending.response = undefined;
      return Promise.resolve(response);
    }
    return fetch(url, init);
  };
};

interface DirectCall<A, E> {
  readonly name: string;
  readonly input: JsonObject;
  readonly answer: (result: unknown) => Effect.Effect<A, E>;
}

const cancelBody = (response: Response) =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- Response.body.cancel
  Effect.promise(() => response.body?.cancel().catch(() => undefined) ?? Promise.resolve());

const transportFetch =
  (
    connection: McpConnection,
    telemetry: Effect.Success<typeof captureTelemetry>,
    rejected: Deferred.Deferred<never, ProviderError | NetworkRefused>,
    answered: Ref.Ref<ErrorResponses>,
    kind: "http" | "sse",
    mode: "discover" | "call",
  ): FetchLike =>
  (url, init) => {
    if (kind === "http" && mode === "call" && (init?.method ?? "GET").toUpperCase() === "GET") {
      return Promise.resolve(new Response(null, { status: 405 }));
    }
    return Effect.runPromiseWith(telemetry.context)(
      Effect.gen(function* () {
        const target = yield* Effect.try({
          try: () => new URL(url),
          catch: () => new McpError({ phase: "transport", reason: "invalid_response" }),
        });
        if (connection.url.username || connection.url.password)
          return yield* new McpError({ phase: "transport", reason: "invalid_input" });
        if (target.origin !== connection.url.origin || target.username || target.password)
          return yield* new McpError({ phase: "transport", reason: "invalid_response" });
        const method = (init?.method ?? "GET").toUpperCase();
        const trace = yield* traceHeaders;
        const headers = yield* Effect.try({
          try: () => {
            const h = new Headers(Redacted.value(connection.headers));
            if (init?.headers !== undefined) {
              new Headers(init.headers).forEach((value, name) => h.set(name, value));
            }
            if (!h.has("user-agent")) h.set("user-agent", "Executor");
            for (const [k, v] of Object.entries(trace)) {
              if (!h.has(k)) h.set(k, v);
            }
            return h;
          },
          catch: () => new McpError({ phase: "transport", reason: "invalid_input" }),
        });
        // oxlint-disable-next-line executor/authored-code-through-adapter -- globalThis.fetch
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            rawMcpFetch(target, {
              ...init,
              headers,
              redirect: init?.redirect ?? "manual",
              signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
            }),
          catch: (error) => failure("transport", error),
        });
        yield* Effect.annotateCurrentSpan("http.response.status_code", response.status);
        const refusal =
          response.status === networkRefusalStatus
            ? response.headers.get(networkRefusalHeader)
            : null;
        if (refusal !== null) {
          // oxlint-disable-next-line executor/authored-code-through-adapter -- Response.body.cancel
          yield* Effect.promise(
            () => response.body?.cancel().catch(() => undefined) ?? Promise.resolve(),
          );
          const decoded = yield* Schema.decodeUnknownEffect(NetworkRefusedHeader)(refusal).pipe(
            Effect.orDie,
          );
          yield* Deferred.fail(rejected, decoded);
          return yield* Effect.fail(decoded);
        }
        if (response.status < 400) return response;
        const { body, upstream } = yield* errorBody(response);
        const headerRecord: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          headerRecord[key.toLowerCase()] = value;
        });
        const session = headers.has("mcp-session-id");
        yield* Ref.update(answered, (responses) =>
          new Map(responses).set(response.status, { upstream, session }),
        );
        const provider = httpProviderError(response.status, headerRecord);
        const optionalStream = kind === "http" && method === "GET";
        if (provider !== undefined && !optionalStream) {
          const refused = providerErrorDetail(provider, { upstream });
          yield* Deferred.fail(rejected, refused);
          return yield* refused;
        }
        return new Response(body, { status: response.status, headers: response.headers });
      }).pipe(
        owned("upstream", "provider.mcp.http", {
          kind: "client",
          attributes: { "http.request.method": (init?.method ?? "GET").toUpperCase() },
        }),
        Effect.mapError((error) => failure("transport", error)),
      ),
      init?.signal ? { signal: init.signal } : {},
    );
  };

/**
 * Name the phase a provider failure happened in, and give a refused request the error its
 * response stated and whether it carried the server's session. Session setup is `connect`; the
 * operation itself is the session's mode.
 */
const explain = <E>(
  error: E,
  phase: "connect" | "discover" | "call",
  responses: ErrorResponses,
) => {
  if (Schema.is(ProviderError)(error)) return providerErrorDetail(error, { phase });
  if (
    phase === "call" &&
    Schema.is(McpError)(error) &&
    error.phase === "transport" &&
    error.reason === "request"
  )
    return new McpError({
      phase,
      reason: error.reason,
      ...(error.status === undefined ? {} : { status: error.status }),
      ...(error.upstream === undefined ? {} : { upstream: error.upstream }),
    });
  if (!Schema.is(McpError)(error) || error.status === undefined) return error;
  const response = responses.get(error.status);
  if (
    response === undefined ||
    ((error.upstream !== undefined || response.upstream === undefined) && !response.session)
  )
    return error;
  const upstream = error.upstream ?? response.upstream;
  return new McpError({
    phase: error.phase,
    reason: error.reason,
    status: error.status,
    ...(upstream === undefined ? {} : { upstream }),
    ...(response.session ? { session: true } : {}),
  });
};

/** Fail with the explained error, reading the session's error response with its status. */
const explained =
  (phase: "connect" | "discover" | "call", answered: Ref.Ref<ErrorResponses>) =>
  <E>(error: E) =>
    Ref.get(answered).pipe(
      Effect.flatMap((responses) => Effect.fail(explain(error, phase, responses))),
    );

function withClient<A, E>(
  connection: McpConnection,
  mode: "discover" | "call",
  use: (client: Client, timeoutMs?: number) => Effect.Effect<A, E>,
  changed?: Effect.Effect<void, unknown>,
  sessionStore?: McpSessionStore,
  accountId?: string,
  direct?: DirectCall<A, E>,
) {
  const attempt = (
    kind: "http" | "sse",
    reused?: CachedMcpSession,
    onFreshSession?: (session: CachedMcpSession) => Effect.Effect<void>,
    onResponses?: (responses: ErrorResponses) => void,
    sent?: SentCall,
    timeoutMs = connection.timeoutMs,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const telemetry = yield* captureTelemetry;
        const rejected = yield* Deferred.make<never, ProviderError | NetworkRefused>();
        const answered = yield* Ref.make<ErrorResponses>(new Map());
        const pending = new Set<Promise<void>>();
        const afterReply = yield* AfterReply;
        let persisted = false;
        const { client, transport } = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const transported = transportFetch(
              connection,
              telemetry,
              rejected,
              answered,
              kind,
              mode,
            );
            const fetch = sent === undefined ? transported : answering(transported, sent);
            const client = new Client(
              { name: "executor-apps", version: "0.1.0" },
              {
                jsonSchemaValidator: mcpJsonSchemaValidator,
                capabilities: mode === "call" ? { elicitation: { form: {} } } : {},
              },
            );
            if (changed !== undefined) {
              client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
                const task = Effect.runPromiseWith(telemetry.context)(
                  changed.pipe(
                    Effect.timeout("5 seconds"),
                    Effect.catchCause(() => Effect.logWarning("MCP catalog invalidation failed")),
                  ),
                );
                pending.add(task);
                // oxlint-disable-next-line executor/authored-code-through-adapter -- Executor's catalog invalidation
                return task.finally(() => pending.delete(task));
              });
            }
            const transport =
              kind === "http"
                ? new StreamableHTTPClientTransport(connection.url, {
                    fetch,
                    ...(reused === undefined
                      ? {}
                      : { sessionId: reused.stateless ? "" : reused.sessionId }),
                    reconnectionOptions: {
                      maxRetries: 0,
                      initialReconnectionDelay: 1_000,
                      maxReconnectionDelay: 1_000,
                      reconnectionDelayGrowFactor: 1,
                    },
                  })
                : new SSEClientTransport(connection.url, { fetch });
            if (reused !== undefined && transport instanceof StreamableHTTPClientTransport) {
              transport.setProtocolVersion(reused.protocolVersion);
            }
            return { client, transport };
          }),
          ({ client, transport }, exit) => {
            const settle = Effect.gen(function* () {
              client.removeNotificationHandler("notifications/tools/list_changed");
              // oxlint-disable-next-line executor/authored-code-through-adapter -- Executor's catalog invalidations
              yield* Effect.promise(async () => {
                await Promise.allSettled(pending);
              });
            });
            const keepAlive =
              kind === "http" && mode === "call" && (reused !== undefined || persisted);
            const end = Effect.gen(function* () {
              if (
                !keepAlive &&
                transport instanceof StreamableHTTPClientTransport &&
                transport.sessionId !== undefined &&
                transport.sessionId !== ""
              ) {
                // oxlint-disable-next-line executor/authored-code-through-adapter -- MCP SDK
                yield* Effect.tryPromise(() => transport.terminateSession()).pipe(
                  Effect.timeout(defaultMcpClientLimits.cleanupTimeoutMs),
                  Effect.ignore,
                );
              }
              // oxlint-disable-next-line executor/authored-code-through-adapter -- MCP SDK
              yield* Effect.tryPromise(() => client.close()).pipe(
                Effect.timeout(defaultMcpClientLimits.cleanupTimeoutMs),
                Effect.ignore,
              );
            });
            if (keepAlive) {
              return settle.pipe(Effect.andThen(end));
            }
            return afterReply !== undefined && mode === "call" && Exit.isSuccess(exit)
              ? settle.pipe(
                  Effect.andThen(afterReply(end.pipe(owned("background", "provider.mcp.close")))),
                )
              : settle.pipe(Effect.andThen(end), owned("upstream", "provider.mcp.close"));
          },
        );
        const wire: Transport =
          transport instanceof StreamableHTTPClientTransport
            ? uniqueRequestIds(transport, sent?.id)
            : transport;
        // oxlint-disable-next-line executor/authored-code-through-adapter -- MCP SDK
        const connect = Effect.tryPromise({
          try: (signal) => client.connect(wire, { signal, timeout: timeoutMs }),
          catch: (error) => failure("connect", error),
        }).pipe(
          Effect.raceFirst(Deferred.await(rejected)),
          Effect.catch(explained("connect", answered)),
          Effect.timeout(timeoutMs),
        );
        yield* reused !== undefined
          ? connect
          : connect.pipe(owned("upstream", "provider.mcp.connect"));
        const result = yield* use(client, timeoutMs).pipe(
          Effect.raceFirst(Deferred.await(rejected)),
          Effect.catch(explained(mode, answered)),
          Effect.tapError(() =>
            onResponses === undefined
              ? Effect.void
              : Ref.get(answered).pipe(Effect.map((responses) => onResponses(responses))),
          ),
        );
        if (
          reused === undefined &&
          kind === "http" &&
          onFreshSession !== undefined &&
          transport instanceof StreamableHTTPClientTransport
        ) {
          const now = yield* Clock.currentTimeMillis;
          const sid = transport.sessionId;
          yield* onFreshSession({
            ...(sid === undefined || sid === "" ? {} : { sessionId: sid }),
            protocolVersion: transport.protocolVersion ?? "2025-03-26",
            stateless: sid === undefined || sid === "",
            savedAt: now,
          });
          persisted = true;
        }
        return result;
      }),
    ).pipe(
      owned("upstream", "provider.mcp.session", {
        attributes: {
          "mcp.transport": kind,
          "mcp.operation": mode,
          "mcp.session.reused": reused !== undefined,
          "server.address": connection.url.hostname,
        },
      }),
    );

  const isCatalogChanged = (message: JSONRPCMessage) =>
    changed !== undefined &&
    "method" in message &&
    !("id" in message) &&
    ToolListChangedNotificationSchema.safeParse(message).success;

  const invalidateCatalog =
    changed === undefined
      ? Effect.void
      : changed.pipe(
          Effect.timeout("5 seconds"),
          Effect.catchCause(() => Effect.logWarning("MCP catalog invalidation failed")),
        );

  const sendDirect = (cached: CachedMcpSession, call: DirectCall<A, E>, id: string) =>
    Effect.gen(function* () {
      const telemetry = yield* captureTelemetry;
      const rejected = yield* Deferred.make<never, ProviderError | NetworkRefused>();
      const answered = yield* Ref.make<ErrorResponses>(new Map());
      const lifetime = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      );
      const fetch = fetchWithinOrigin(
        transportFetch(connection, telemetry, rejected, answered, "http", "call"),
      );
      const postHeaders = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": cached.protocolVersion,
        ...(cached.stateless || cached.sessionId === undefined
          ? {}
          : { "mcp-session-id": cached.sessionId }),
      };
      let responded = false;
      const notifyCancelled = (reason: string) =>
        // oxlint-disable-next-line executor/authored-code-through-adapter -- MCP JSON-RPC cancellation notification
        Effect.promise(async () => {
          const cancelAbort = new AbortController();
          const timer = setTimeout(() => cancelAbort.abort(), 1_000);
          try {
            const response = await fetch(connection.url, {
              method: "POST",
              headers: postHeaders,
              body: JSON.stringify({
                jsonrpc: "2.0",
                method: "notifications/cancelled",
                params: { requestId: id, reason },
              }),
              signal: cancelAbort.signal,
            });
            await response.body?.cancel();
          } catch {
          } finally {
            clearTimeout(timer);
          }
        });
      const sending = Effect.gen(function* () {
        // oxlint-disable-next-line executor/authored-code-through-adapter -- MCP Streamable HTTP POST
        const response = yield* Effect.tryPromise({
          try: () =>
            fetch(connection.url, {
              method: "POST",
              headers: postHeaders,
              body: JSON.stringify({
                jsonrpc: "2.0",
                id,
                method: "tools/call",
                params: { name: call.name, arguments: call.input },
              }),
              signal: lifetime.signal,
            }),
          catch: (error) => failure("call", error),
        });
        responded = true;
        if (!response.ok) {
          yield* cancelBody(response);
          return yield* Effect.fail(
            failure("call", new StreamableHTTPError(response.status, "Error POSTing to endpoint")),
          );
        }
        const media = mediaTypeEssence(response.headers.get("content-type"));
        if (response.status === 202) {
          yield* cancelBody(response);
          return yield* new McpError({ phase: "call", reason: "invalid_response" });
        }
        if (media === "text/event-stream") return { streamed: response } as const;
        if (media !== "application/json") {
          yield* cancelBody(response);
          return yield* Effect.fail(
            failure("call", new StreamableHTTPError(-1, "Unexpected content type")),
          );
        }
        // oxlint-disable-next-line executor/authored-code-through-adapter -- Response.json
        const data = yield* Effect.tryPromise({
          try: () => response.json(),
          catch: (error) => failure("call", error),
        }).pipe(owned("upstream", "provider.mcp.body", { kind: "client" }));
        const messages = yield* Effect.try({
          try: () =>
            (Array.isArray(data) ? data : [data]).map((message) =>
              JSONRPCMessageSchema.parse(message),
            ),
          catch: (error) => failure("call", error),
        });
        const catalogChanged = messages.some(isCatalogChanged);
        const reply = messages.find(
          (message) => !("method" in message) && "id" in message && message.id === id,
        );
        if (reply === undefined)
          return yield* new McpError({ phase: "call", reason: "invalid_response" });
        if ("error" in reply)
          return yield* Effect.fail(
            failure(
              "call",
              ProtocolError.fromError(reply.error.code, reply.error.message, reply.error.data),
            ),
          );
        if (!("result" in reply))
          return yield* new McpError({ phase: "call", reason: "invalid_response" });
        const parsed = CallToolResultSchema.safeParse(reply.result);
        if (!parsed.success) return yield* Effect.fail(failure("call", parsed.error));
        return { answered: parsed.data, catalogChanged } as const;
      }).pipe(
        Effect.raceFirst(Deferred.await(rejected)),
        Effect.timeoutOrElse({
          duration: connection.timeoutMs,
          orElse: () =>
            (responded ? Effect.void : notifyCancelled("Request timed out")).pipe(
              Effect.andThen(Effect.fail(new McpError({ phase: "call", reason: "timeout" }))),
            ),
        }),
        Effect.onInterrupt(() => (responded ? Effect.void : notifyCancelled("Request cancelled"))),
        Effect.catch(explained("call", answered)),
      );
      return { sending, answered };
    });

  const directCall = (
    cached: CachedMcpSession,
    call: DirectCall<A, E>,
    onResponses: (responses: ErrorResponses) => void,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;
        const id = crypto.randomUUID();
        const { sending, answered } = yield* sendDirect(cached, call, id);
        const sent = yield* sending.pipe(
          Effect.tapError(() =>
            Ref.get(answered).pipe(Effect.map((responses) => onResponses(responses))),
          ),
          owned("upstream", "provider.mcp.request", {
            kind: "client",
            attributes: {
              "rpc.system.name": "jsonrpc",
              "rpc.method": "tools/call",
              "mcp.tool.name": call.name,
              "mcp.transport": "http",
              "mcp.operation": "call",
              "mcp.session.reused": true,
            },
          }),
        );
        if ("streamed" in sent) {
          const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
          const remainingMs = Math.max(1, connection.timeoutMs - elapsed);
          return yield* attempt(
            "http",
            cached,
            undefined,
            undefined,
            { id, response: sent.streamed },
            remainingMs,
          );
        }
        if (sent.catalogChanged) yield* invalidateCatalog;
        return yield* call.answer(sent.answered);
      }),
    );

  /** A session of its own, ended when the operation does, over SSE where Streamable HTTP is not served. */
  const unkept = attempt("http").pipe(
    Effect.catch((error) =>
      Schema.is(McpError)(error) &&
      error.phase === "connect" &&
      (error.status === 404 || error.status === 405)
        ? attempt("sse")
        : Effect.fail(error),
    ),
  );
  const run =
    mode !== "call"
      ? unkept
      : Effect.gen(function* () {
          const digest = yield* keptSessionDigest(
            connection.url,
            Redacted.value(connection.headers),
            accountId,
          );
          if (digest === undefined) return yield* unkept;
          const now = yield* Clock.currentTimeMillis;
          const afterReply = yield* AfterReply;
          const terminate = (session: CachedMcpSession | undefined) => {
            if (
              session === undefined ||
              session.stateless ||
              session.sessionId === undefined ||
              session.sessionId === ""
            )
              return Effect.void;
            const headers = new Headers(Redacted.value(connection.headers));
            headers.set("mcp-session-id", session.sessionId);
            headers.set("mcp-protocol-version", session.protocolVersion);
            // oxlint-disable-next-line executor/authored-code-through-adapter -- rawMcpFetch DELETE
            const work = Effect.tryPromise({
              try: async (signal) => {
                const response = await rawMcpFetch(connection.url, {
                  method: "DELETE",
                  headers,
                  redirect: "manual",
                  signal,
                });
                await response.body?.cancel().catch(() => undefined);
              },
              catch: (error) => failure("transport", error),
            }).pipe(
              Effect.timeout(defaultMcpClientLimits.cleanupTimeoutMs),
              Effect.ignore,
              owned("background", "provider.mcp.close"),
            );
            return afterReply !== undefined ? afterReply(work) : work;
          };
          const persist = (session: CachedMcpSession) =>
            Effect.gen(function* () {
              const displaced = writeIsolateSession(digest, session);
              if (displaced !== undefined) yield* terminate(displaced);
              if (sessionStore === undefined) return;
              const work = sessionStore.save(digest, session).pipe(Effect.ignore);
              if (afterReply !== undefined) yield* afterReply(work);
              else yield* work;
            });
          const clear = (expected: CachedMcpSession) =>
            Effect.gen(function* () {
              if (!deleteIsolateSession(digest, expected)) return;
              if (sessionStore === undefined) return;
              const work = sessionStore.clear(digest).pipe(Effect.ignore);
              if (afterReply !== undefined) yield* afterReply(work);
              else yield* work;
            });
          const isolateLookup = readIsolateSession(digest, now);
          const isolateHit = isolateLookup.hit;
          const storedHit = isolateHit === undefined ? sessionStore?.read(digest) : undefined;
          const expiredSession =
            isolateLookup.expired ??
            (storedHit !== undefined && now - storedHit.savedAt >= sessionTtlMs
              ? storedHit
              : undefined);
          if (expiredSession !== undefined) yield* terminate(expiredSession);
          const cached =
            isolateHit ??
            (storedHit !== undefined && now - storedHit.savedAt < sessionTtlMs
              ? storedHit
              : undefined);
          if (cached !== undefined) {
            if (isolateHit === undefined) writeIsolateSession(digest, cached);
            let errorResponses: ErrorResponses = new Map();
            const onResponses = (responses: ErrorResponses) => {
              errorResponses = responses;
            };
            const reusedResult = yield* Effect.result(
              direct === undefined
                ? attempt("http", cached, undefined, onResponses)
                : directCall(cached, direct, onResponses),
            );
            if (reusedResult._tag === "Success") {
              if (now - cached.savedAt >= sessionTtlMs / 2) {
                const refreshed: CachedMcpSession = { ...cached, savedAt: now };
                if (
                  refreshIsolateSession(digest, cached, refreshed) &&
                  sessionStore !== undefined
                ) {
                  const work = sessionStore.save(digest, refreshed).pipe(Effect.ignore);
                  if (afterReply !== undefined) yield* afterReply(work);
                  else yield* work;
                }
              }
              return reusedResult.success;
            }
            const { failure: refusal } = reusedResult;
            const expired = isExpiredSessionError(refusal, errorResponses, cached);
            if (expired || (Schema.is(ProviderError)(refusal) && refusesCredentials(refusal)))
              yield* clear(cached);
            if (!expired) return yield* Effect.fail(refusal);
          }
          return yield* attempt("http", undefined, persist).pipe(
            Effect.catch((error) =>
              Schema.is(McpError)(error) &&
              error.phase === "connect" &&
              (error.status === 404 || error.status === 405)
                ? attempt("sse")
                : Effect.fail(error),
            ),
          );
        });

  return run.pipe(
    (operation) =>
      mode === "discover" ? operation.pipe(Effect.timeout(connection.timeoutMs)) : operation,
    Effect.catchTag("TimeoutError", () =>
      Effect.fail(new McpError({ phase: "transport", reason: "timeout" })),
    ),
  );
}

/** Call again over MCP 2026-07-28 when the server refused, unrun, a call that did not offer forms. */
const formCall = (
  connection: McpConnection,
  name: string,
  input: JsonObject,
  context: McpToolContext,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const telemetry = yield* captureTelemetry;
      const rejected = yield* Deferred.make<never, ProviderError | NetworkRefused>();
      const answered = yield* Ref.make<ErrorResponses>(new Map());
      const fetch = fetchWithinOrigin(
        transportFetch(connection, telemetry, rejected, answered, "http", "call"),
      );
      return yield* mcpFormCall(
        connection,
        (headers, body) =>
          // oxlint-disable-next-line executor/authored-code-through-adapter -- MCP Streamable HTTP POST
          Effect.tryPromise({
            try: (signal) => fetch(connection.url, { method: "POST", headers, body, signal }),
            catch: (error) => failure("call", error),
          }).pipe(
            Effect.filterOrElse(
              (response) => response.ok,
              (response) =>
                cancelBody(response).pipe(
                  Effect.andThen(
                    Effect.fail(
                      failure(
                        "call",
                        new StreamableHTTPError(response.status, "Error POSTing to endpoint"),
                      ),
                    ),
                  ),
                ),
            ),
          ),
        name,
        input,
        context,
      ).pipe(Effect.raceFirst(Deferred.await(rejected)), Effect.catch(explained("call", answered)));
    }),
  );

/** Discover and call with a fresh selected-account transport for each operation. */
export const mcpClientEffect = (input: McpToolsOptions, changed?: Effect.Effect<void, unknown>) =>
  Effect.gen(function* () {
    const sessionStore = yield* McpSessionStoreService;
    const options = yield* Schema.decodeUnknownEffect(McpToolsOptions)(input).pipe(
      Effect.mapError(() => new McpError({ phase: "connect", reason: "invalid_input" })),
    );
    const url = new URL(options.url);
    if (url.username || url.password || url.hash)
      return yield* new McpError({ phase: "connect", reason: "invalid_input" });
    const connection: McpConnection = {
      url,
      headers: Redacted.make({ ...options.headers }),
      timeoutMs: options.timeoutMs ?? defaultMcpClientLimits.timeoutMs,
    };
    const forAccount = <A, E>(
      effect: Effect.Effect<A, E | McpError | ProviderError | NetworkRefused>,
    ) =>
      effect.pipe(
        Effect.mapError((error) =>
          options.accountId === undefined ? error : accountProviderError(error, options.accountId),
        ),
      );
    const shared = mcpClient(
      (mode, use) =>
        forAccount(withClient(connection, mode, use, changed, sessionStore, options.accountId)),
      connection.timeoutMs,
      failure,
    );
    const call: McpClient["call"] = (name, input, context) =>
      forAccount(
        withClient(
          connection,
          "call",
          (client, timeoutMs) =>
            mcpCall(client, name, input, context, timeoutMs ?? connection.timeoutMs, failure),
          changed,
          sessionStore,
          options.accountId,
          { name, input, answer: mcpToolResult },
        ).pipe(
          Effect.catchIf(needsFormsPerRequest, (error) =>
            context.elicit === undefined
              ? Effect.fail(error)
              : formCall(connection, name, input, context),
          ),
        ),
      ).pipe(owned("upstream", "provider.mcp.call", { attributes: { "mcp.tool.name": name } }));
    return { ...shared, call };
  });

/**
 * Whether the server refused a check for lacking credentials: a 401, or a 403 that is not rate
 * limiting, whether it came at initialization or while listing tools.
 */
const refusesCredentials = (error: McpError | ProviderError) =>
  Schema.is(ProviderError)(error) &&
  Match.value(error.reason).pipe(
    Match.whenOr("unauthorized", "forbidden", "rejected", () => true),
    Match.whenOr("rate_limited", "unavailable", () => false),
    Match.exhaustive,
  );

/**
 * Check one account: initialize and read the first page of tools with the account's headers, then
 * repeat that with no headers on a fresh transport. A refused account fails with its
 * `ProviderError`, and anything else that stops the first check is an `McpError`; the second never
 * runs. The check passes only when the server refuses the second, which shows it checked the
 * credentials. Otherwise it fails with `McpCredentialsUnverified`. Both share one budget, which
 * ends early enough before the check context's deadline to close the session and report why.
 */
export const mcpHealthEffect = (check: McpHealthCheck, options: McpHealthOptions) =>
  Effect.gen(function* () {
    const { deadline, timeoutMs, ...parsed } = yield* Schema.decodeUnknownEffect(McpHealthInput)({
      ...options,
      accountId: check.account.id,
      signal: check.signal,
      deadline: check.deadline,
    }).pipe(Effect.mapError(() => new McpError({ phase: "connect", reason: "invalid_input" })));
    const end = Math.min(
      (yield* Clock.currentTimeMillis) + (timeoutMs ?? defaultMcpClientLimits.timeoutMs),
      deadline === undefined ? Number.POSITIVE_INFINITY : deadline - mcpHealthReserveMs,
    );
    /** What is left of the budget for the next attempt; a timeout once it is spent. */
    const remaining = Effect.flatMap(Clock.currentTimeMillis, (now) =>
      end - now >= 1
        ? Effect.succeed(Math.floor(end - now))
        : Effect.fail(new McpError({ phase: "transport", reason: "timeout" })),
    );
    yield* (yield* mcpClientEffect({ ...parsed, timeoutMs: yield* remaining })).check;
    return yield* remaining.pipe(
      Effect.flatMap((timeoutMs) =>
        mcpClientEffect({ url: parsed.url, signal: parsed.signal, timeoutMs }),
      ),
      Effect.flatMap((anonymous) => anonymous.check),
      Effect.matchEffect({
        onSuccess: () => Effect.fail(new McpCredentialsUnverified({ anonymous: "answered" })),
        onFailure: (error): Effect.Effect<void, McpCredentialsUnverified | NetworkRefused> =>
          Schema.is(NetworkRefused)(error)
            ? Effect.fail(error)
            : refusesCredentials(error)
              ? Effect.void
              : Effect.fail(new McpCredentialsUnverified({ anonymous: error })),
      }),
      owned("upstream", "provider.mcp.anonymous"),
    );
  }).pipe(owned("upstream", "provider.mcp.health"));

/** Discover and compile all tools for connection probes and low-level consumers. */
export const mcpToolsEffect = (input: McpToolsOptions) =>
  mcpClientEffect(input).pipe(Effect.flatMap(adaptMcpTools));
