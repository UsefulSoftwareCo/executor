import { defaultMcpLimits, withKeepAlive } from "@executor-js/mcp";
import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { traceHeaders } from "@executor-js/telemetry";
import {
  McpAuthentication,
  browserMcpRequest,
  callerSpanAttributes,
  mcpChallenge,
  mcpSessionKey,
} from "@executor-js/hosted-server";
import * as Cloudflare from "alchemy/Cloudflare";
import { Clock, Effect, Option, Schema, Stream } from "effect";
import { NamedOrganizationsList, isNamedOrganization } from "@executor-js/sdk/core";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { HttpServerError } from "effect/http/HttpServerError";
import { clientLeftStatus } from "../implementation/client-left.ts";
import {
  type McpRequestBody,
  type McpRequestTooLarge,
  answerRestart,
  forwardMcpRequest,
  mcpRequestTooLarge,
  readMcpRequestBody,
  refuseTooDeep,
} from "../implementation/mcp-forward.ts";
import {
  mcpMethodHeader,
  mcpRequestSize,
  mcpToolHeader,
} from "../implementation/mcp-request-method.ts";
import { legacyToolkitHeader } from "../implementation/v1-legacy-mcp.ts";
import {
  mcpSessionNotFound,
  sessionOrganizationHeader,
  verifyMcpSessionId,
} from "../implementation/mcp-session-id.ts";
import {
  authenticatedSessionlessMcp,
  missingRootsSession,
} from "../implementation/mcp-sessionless.ts";
import { timedForward } from "../implementation/mcp-session-timing.ts";
import { gatewayKeepsAlive } from "../implementation/mcp-keep-alive.ts";
import { keepOpenWithoutSession } from "../implementation/mcp-quiet-stream.ts";
import { observeMcpStream } from "../implementation/mcp-stream-observability.ts";
import { coloOf } from "./colo.ts";
import type { McpSessionObject } from "./mcp-session.ts";
import { cloudQuietStreams } from "./quiet-streams-binding.ts";
import { mcpSessionKeys } from "./mcp-session-keys.ts";
import { McpServer } from "./mcp-server-worker.ts";

const twinSessionsUnavailable = () =>
  HttpServerResponse.jsonUnsafe(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32603,
        message:
          "New-format apps are on for this organisation, and the part of Executor that serves its sessions could not be reached. Nothing was done; try again shortly.",
      },
    },
    { status: 503, headers: { "cache-control": "no-store" } },
  );

export class McpSession extends Cloudflare.DurableObject<McpSession, McpSessionObject>()(
  "McpSession",
) {}

export const sessionWorkerLimits = { cpuMs: defaultMcpLimits.timeoutMs };

export const SessionNamespace = Schema.declare(
  (value): value is Pick<DurableObjectNamespace, "get" | "idFromName" | "idFromString"> =>
    typeof value === "object" &&
    value !== null &&
    "get" in value &&
    typeof value.get === "function" &&
    "idFromName" in value &&
    typeof value.idFromName === "function" &&
    "idFromString" in value &&
    typeof value.idFromString === "function",
);

export const twinSessionsBinding = "McpSessionApps";

export const mcpBindingHeader = "x-executor-mcp-binding";

const routingHintLimit = 512;
const routingHintMillis = 5 * 60_000;

interface RoutingHint {
  readonly sessionKey: string;
  readonly twin: boolean;
  readonly organization: string;
  readonly expiresAt: number;
}

type RoutedSession = Omit<RoutingHint, "expiresAt">;

const routingHints = new Map<string, RoutingHint>();

const routingHintKey = (
  authorization: string,
  pathname: string,
  search: string,
  organizationHeader: string,
) =>
  Effect.promise(() =>
    crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${authorization}\0${pathname}\0${search}\0${organizationHeader}`),
    ),
  ).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

const recallRoutingHint = (key: string, now: number) => {
  const hint = routingHints.get(key);
  if (hint === undefined || hint.expiresAt > now) return hint;
  routingHints.delete(key);
  return undefined;
};

const rememberRoutingHint = (key: string, hint: RoutingHint) => {
  routingHints.delete(key);
  const oldest = routingHints.size >= routingHintLimit ? routingHints.keys().next() : undefined;
  if (oldest !== undefined && oldest.done !== true) routingHints.delete(oldest.value);
  routingHints.set(key, hint);
};

const forgetNothing = (_routed: RoutedSession) => Effect.void;

export const cloudMcp = Effect.gen(function* () {
  const sessions = yield* McpSession.from(McpServer);
  const environment = yield* Cloudflare.WorkerEnvironment;
  const named = yield* NamedOrganizationsList;
  const twinSessions = Schema.decodeUnknownOption(SessionNamespace)(
    (environment as Record<string, unknown>)[twinSessionsBinding],
  );
  const keys = yield* mcpSessionKeys;
  const quietStreams = yield* cloudQuietStreams;
  const gatewayColo = Effect.promise(() => import("cloudflare:workers")).pipe(
    Effect.map(({ waitUntil }) =>
      coloOf((lookup) => waitUntil(Effect.runPromise(lookup)), environment),
    ),
  );
  // external: Cloudflare creates a Durable Object near its caller and does not move it closer later. This fetch handler is placed beside the database, so no location hint is passed: "enam" also allows Atlanta, Miami and Chicago, and a third of new sessions landed there.
  const mainSession = (sessionKey: string) => sessions.getByName(sessionKey);
  const twinSession = (
    namespace: Pick<DurableObjectNamespace, "get" | "idFromName">,
    sessionKey: string,
  ) => Cloudflare.fromCloudflareFetcher(namespace.get(namespace.idFromName(sessionKey)));
  const send = (
    route:
      | {
          readonly kind: "authenticated";
          readonly caller: ReturnType<typeof callerSpanAttributes>;
        }
      | { readonly kind: "session" }
      | { readonly kind: "hinted" },
    carries: "json-rpc" | "approval",
    body: McpRequestBody,
    fetch: (
      attempt: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError>,
  ) =>
    Effect.flatMap(Effect.option(Effect.currentSpan), (server) =>
      Effect.gen(function* () {
        yield* Effect.annotateCurrentSpan(
          route.kind === "authenticated"
            ? { "executor.mcp.route": route.kind, ...route.caller }
            : { "executor.mcp.route": route.kind },
        );
        yield* Effect.annotateCurrentSpan("executor.mcp.colo", yield* gatewayColo);
        const request = yield* HttpServerRequest.HttpServerRequest;
        let method: string | undefined;
        let tool: string | undefined;
        if (carries === "json-rpc" && request.method === "POST") {
          const attributes = body.attributes;
          method = attributes["rpc.method"];
          tool = attributes["executor.mcp.tool"];
          yield* Effect.annotateCurrentSpan({ ...attributes, ...mcpRequestSize(body.text) });
          if (Option.isSome(server))
            for (const [key, value] of Object.entries(attributes))
              server.value.attribute(key, value);
        }
        return yield* Effect.gen(function* () {
          const headers = yield* traceHeaders;
          const {
            [mcpMethodHeader]: _sent,
            [mcpToolHeader]: _sentTool,
            ...received
          } = request.headers;
          const traced = request.modify({
            headers: {
              ...received,
              ...headers,
              ...(method === undefined ? {} : { [mcpMethodHeader]: method }),
              ...(tool === undefined ? {} : { [mcpToolHeader]: tool }),
              ...gatewayKeepsAlive,
            },
          });
          const response = yield* refuseTooDeep(
            forwardMcpRequest(traced, body, (attempt) => timedForward(fetch(attempt))),
          );
          const organization = response.headers[sessionOrganizationHeader];
          if (organization !== undefined)
            yield* Effect.annotateCurrentSpan("executor.organization.id", organization);
          const forwarded = HttpServerResponse.removeHeader(response, sessionOrganizationHeader);
          if (!quietStreams(method, request.headers["user-agent"], organization)) return forwarded;
          yield* Effect.annotateCurrentSpan("executor.mcp.stream.quiet", true);
          return keepOpenWithoutSession(forwarded);
        }).pipe(
          Effect.flatMap(observeMcpStream("gateway", method)),
          answerRestart(body.requests),
          Effect.map(withKeepAlive),
        );
      }).pipe(Effect.withSpan("mcp.session.forward")),
    );
  const forward =
    (
      carries: "json-rpc" | "approval",
      readBody: Effect.Effect<
        McpRequestBody,
        McpRequestTooLarge,
        HttpServerRequest.HttpServerRequest
      >,
      remember: (routed: RoutedSession) => Effect.Effect<void>,
    ) =>
    (access: Parameters<typeof mcpSessionKey>[0]) => {
      const caller = callerSpanAttributes(access.access.organization, access.userId);
      const sessionKey = mcpSessionKey(access);
      const organization = access.access.organization;
      const rememberAnswered =
        (twin: boolean) => (response: HttpServerResponse.HttpServerResponse) =>
          response.status < 400 && response.headers[mcpBindingHeader] !== "refused"
            ? remember({ sessionKey, twin, organization })
            : Effect.void;
      return Effect.annotateCurrentSpan(caller).pipe(
        Effect.andThen(
          named.kind === "named" && isNamedOrganization(named, organization)
            ? Option.isNone(twinSessions)
              ? Effect.annotateCurrentSpan("executor.apps_platform.build", "forward-unbound").pipe(
                  Effect.as(twinSessionsUnavailable()),
                )
              : Effect.annotateCurrentSpan("executor.apps_platform.build", "forwarded").pipe(
                  Effect.andThen(readBody),
                  Effect.flatMap((body) =>
                    send({ kind: "authenticated", caller }, carries, body, (attempt) =>
                      twinSession(twinSessions.value, sessionKey).fetch(attempt),
                    ),
                  ),
                  Effect.tap(rememberAnswered(true)),
                )
            : readBody.pipe(
                Effect.flatMap((body) =>
                  send({ kind: "authenticated", caller }, carries, body, (attempt) =>
                    mainSession(sessionKey).fetch(attempt),
                  ),
                ),
                Effect.tap(rememberAnswered(false)),
              ),
        ),
      );
    };
  const hinted = (hint: RoutingHint, body: McpRequestBody) =>
    send({ kind: "hinted" }, "json-rpc", body, (attempt) =>
      hint.twin && Option.isSome(twinSessions)
        ? twinSession(twinSessions.value, hint.sessionKey).fetch(attempt)
        : mainSession(hint.sessionKey).fetch(attempt),
    );
  const sessionless = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const readBody = yield* Effect.cached(readMcpRequestBody);
    const authorization = request.headers.authorization;
    if (
      request.method !== "POST" ||
      authorization === undefined ||
      !/^Bearer \S+$/iu.test(authorization) ||
      request.headers[legacyToolkitHeader] !== undefined
    )
      return yield* authenticatedSessionlessMcp(
        readBody,
        forward("json-rpc", readBody, forgetNothing),
      );
    const parsedUrl = new URL(request.url, "https://mcp.internal");
    const key = yield* routingHintKey(
      authorization,
      parsedUrl.pathname,
      parsedUrl.search,
      request.headers["x-executor-organization"] ?? "",
    );
    const authenticated = authenticatedSessionlessMcp(
      readBody,
      forward("json-rpc", readBody, (routed) =>
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          Effect.sync(() =>
            rememberRoutingHint(key, { ...routed, expiresAt: now + routingHintMillis }),
          ),
        ),
      ),
    );
    const hint = recallRoutingHint(key, yield* Clock.currentTimeMillis);
    const auth = yield* McpAuthentication;
    if (
      hint === undefined ||
      (hint.twin && Option.isNone(twinSessions)) ||
      (request.headers.origin !== undefined && request.headers.origin !== auth.origin)
    ) {
      yield* Effect.annotateCurrentSpan("executor.mcp.route_hint", "miss");
      return yield* authenticated;
    }
    const message = yield* readBody;
    if (missingRootsSession(request, message)) return yield* authenticated;
    const response = yield* hinted(hint, message);
    if (response.headers[mcpBindingHeader] === "refused") {
      const body = response.body;
      const cleanup =
        body._tag === "Raw" && body.body instanceof Response
          ? (() => {
              const rawResponse = body.body;
              return Effect.promise(
                () => rawResponse.body?.cancel().catch(() => undefined) ?? Promise.resolve(),
              ).pipe(Effect.asVoid);
            })()
          : body._tag === "Stream"
            ? Stream.runHead(body.stream).pipe(Effect.ignore, Effect.asVoid)
            : undefined;
      if (cleanup !== undefined) {
        yield* Effect.tryPromise(() => import("cloudflare:workers")).pipe(
          Effect.flatMap(({ waitUntil }) =>
            Effect.sync(() => {
              waitUntil(Effect.runPromise(cleanup));
            }),
          ),
          Effect.catch(() => Effect.forkDetach(cleanup).pipe(Effect.asVoid)),
        );
      }
      routingHints.delete(key);
      yield* Effect.annotateCurrentSpan("executor.mcp.route_hint", "refused");
      return yield* authenticated;
    }
    if (response.status >= 400 && response.status !== clientLeftStatus) routingHints.delete(key);
    yield* Effect.annotateCurrentSpan("executor.mcp.route_hint", "hit");
    return HttpServerResponse.setHeader(response, "cache-control", "no-store");
  });
  const inSession = (value: string) =>
    Effect.gen(function* () {
      const auth = yield* McpAuthentication;
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.headers.origin !== undefined && request.headers.origin !== auth.origin)
        return HttpServerResponse.empty({ status: 403 });
      if (!/^Bearer \S+$/iu.test(request.headers.authorization ?? "")) {
        yield* Effect.annotateCurrentSpan("executor.mcp.session_id", "unauthenticated");
        return yield* mcpChallenge;
      }
      const address = yield* verifyMcpSessionId(yield* keys, value);
      if (Option.isNone(address)) {
        yield* Effect.annotateCurrentSpan("executor.mcp.session_id", "refused");
        return mcpSessionNotFound();
      }
      if (address.value.twin === true && Option.isNone(twinSessions)) {
        yield* Effect.annotateCurrentSpan("executor.mcp.session_id", "twin-unbound");
        return mcpSessionNotFound();
      }
      const namespace =
        address.value.twin === true && Option.isSome(twinSessions)
          ? twinSessions.value
          : yield* Schema.decodeUnknownEffect(SessionNamespace)(environment.McpSession).pipe(
              Effect.orDie,
            );
      const id = yield* Effect.try(() => namespace.idFromString(address.value.objectId)).pipe(
        Effect.option,
      );
      if (Option.isNone(id)) {
        yield* Effect.annotateCurrentSpan("executor.mcp.session_id", "unroutable");
        return mcpSessionNotFound();
      }
      const object = Cloudflare.fromCloudflareFetcher(namespace.get(id.value));
      const body = yield* readMcpRequestBody;
      return yield* send({ kind: "session" }, "json-rpc", body, (attempt) => object.fetch(attempt));
    }).pipe(Effect.map(HttpServerResponse.setHeader("cache-control", "no-store")));
  return {
    http: Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
      const session = request.headers["mcp-session-id"];
      return session === undefined ? sessionless : inSession(session);
    }).pipe(
      Effect.catchTag("McpRequestTooLarge", () => mcpRequestTooLarge),
      Effect.map(HttpServerResponse.removeHeader(mcpBindingHeader)),
    ),
    approvals: browserMcpRequest(forward("approval", readMcpRequestBody, forgetNothing)).pipe(
      Effect.catchTag("McpRequestTooLarge", () => mcpRequestTooLarge),
      Effect.map(HttpServerResponse.removeHeader(mcpBindingHeader)),
    ),
  };
});
