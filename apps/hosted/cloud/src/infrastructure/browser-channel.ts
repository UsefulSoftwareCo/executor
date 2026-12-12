import {
  sameOriginBrowserMutation,
  type BridgeAuth,
  type BridgePrincipal,
  type PublicSession,
} from "@executor-js/browser-bridge/contracts";
import {
  type BrowserCredentialState,
  HOSTED_BROWSER_UNAUTHORIZED_MESSAGE,
  authenticateBrowserBearer,
  authenticateBrowserPage,
  browserDashboard,
  isBrowserMcpRequest,
  normalizeChannelAuth,
} from "@executor-js/hosted-server/browser-channel";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import type { RpcCallError } from "alchemy/Rpc";
import { Clock, Effect, Layer, Option, type Scope } from "effect";
import {
  Headers as HttpHeaders,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import type { HttpServerError } from "effect/http/HttpServerError";
import type { ObjectBuildReporting } from "../contracts/release.ts";
import {
  BROWSER_WS_MAX_AGE_MS,
  BROWSER_WS_TICKET_TTL_MS,
  signBrowserWsTicket,
  verifyBrowserWsTicket,
} from "../implementation/browser-ws-ticket.ts";
import { redirectTo } from "../implementation/host-roles.ts";
import type { McpSessionKeys } from "../implementation/mcp-session-id.ts";
import { BrowserBridge } from "./browser-bridge-worker.ts";
import { doLocationHintFromEnv } from "./location-hint.ts";

export const INTERNAL_PRINCIPAL_HEADER = "x-executor-bridge-principal";
export const INTERNAL_HEADER_PREFIX = "x-executor-bridge-";
export const INTERNAL_WS_NONCE_HEADER = "x-executor-bridge-ws-nonce";
export const INTERNAL_WS_CREDENTIAL_HEADER = "x-executor-bridge-ws-credential";

const WS_PATH_PATTERN = /^\/api\/browser-bridge\/session\/([^/]+)\/ws$/u;

export interface BrowserChannelListResult {
  readonly sessions: readonly PublicSession[];
  readonly now: number;
}

export interface BrowserChannelCredentialRef {
  readonly sessionId: string;
  readonly credentialRef?: string;
}

export interface BrowserChannelHandler extends ObjectBuildReporting {
  readonly fetch: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    unknown,
    HttpServerRequest.HttpServerRequest | Scope.Scope | RuntimeContext
  >;
  readonly listPublic: (
    principal: BridgePrincipal,
  ) => Effect.Effect<BrowserChannelListResult, never, RuntimeContext>;
  readonly closeSession: (
    principal: BridgePrincipal,
    sessionId: string,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
  readonly activeCredentials: (
    principal: BridgePrincipal,
  ) => Effect.Effect<readonly BrowserChannelCredentialRef[], never, RuntimeContext>;
  readonly revokeSession: (
    principal: BridgePrincipal,
    sessionId: string,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
  readonly webSocketMessage?: (
    socket: Cloudflare.WebSocket,
    message: string | ArrayBuffer,
  ) => Effect.Effect<void>;
  readonly webSocketClose?: (
    socket: Cloudflare.WebSocket,
    code: number,
    reason: string,
    wasClean: boolean,
  ) => Effect.Effect<void>;
  readonly webSocketError?: (socket: Cloudflare.WebSocket, error: unknown) => Effect.Effect<void>;
}

export class BrowserChannel extends Cloudflare.DurableObject<
  BrowserChannel,
  BrowserChannelHandler
>()("BrowserChannel") {}

export const browserChannelKey = (principal: BridgePrincipal): string =>
  `${principal.userId}\0${principal.organizationId ?? ""}`;

export interface DurableKvLike {
  readonly get: (key: string) => unknown;
  readonly put: (key: string, value: unknown) => void;
  readonly delete: (key: string) => boolean | void;
  readonly list: (options?: { readonly prefix?: string }) => Iterable<[string, unknown]>;
}

export const stripInternalHeaders = (
  headers: HttpServerRequest.HttpServerRequest["headers"],
): Record<string, string | undefined> => {
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!key.toLowerCase().startsWith(INTERNAL_HEADER_PREFIX)) {
      next[key] = value;
    }
  }
  return next;
};

export interface BrowserChannelStub<R = never> {
  readonly fetch: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError, R>;
  readonly listPublic: (
    principal: BridgePrincipal,
  ) => Effect.Effect<BrowserChannelListResult, RpcCallError, R>;
  readonly closeSession: (
    principal: BridgePrincipal,
    sessionId: string,
  ) => Effect.Effect<boolean, RpcCallError, R>;
  readonly activeCredentials?: (
    principal: BridgePrincipal,
  ) => Effect.Effect<readonly BrowserChannelCredentialRef[], RpcCallError, R>;
  readonly revokeSession?: (
    principal: BridgePrincipal,
    sessionId: string,
  ) => Effect.Effect<boolean, RpcCallError, R>;
}

export interface BrowserChannelClients<R = never> {
  readonly getByName: (name: string) => BrowserChannelStub<R>;
}

const jsonResponse = (body: unknown, status = 200) =>
  HttpServerResponse.fromWeb(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    }),
  );

const unavailableResponse = () =>
  jsonResponse({ error: "Executor could not check the credential. Try again." }, 503);

const bridgeUnavailableResponse = () =>
  jsonResponse({ error: "Executor browser channel is temporarily unavailable. Try again." }, 503);

export const cloudBrowserRoutes = <R = never, BgR = never>(
  channels: BrowserChannelClients<R>,
  options: {
    readonly dashboardOrigin: string;
    readonly publicOrigin: string;
    readonly allowedOrigins: readonly string[];
    readonly onSessionOpened?: (principal: BridgePrincipal) => Effect.Effect<void>;
    readonly scheduleBackground?: (effect: Effect.Effect<void>) => Effect.Effect<void, never, BgR>;
    readonly wsKeys?: Effect.Effect<McpSessionKeys>;
    readonly verifyCredentialActive?: (
      credentialRef: string,
      principal: BridgePrincipal,
    ) => Effect.Effect<BrowserCredentialState>;
  },
) => {
  // external: an MV3 service worker cannot set Authorization on a WebSocket upgrade.
  const webSocket = (request: HttpServerRequest.HttpServerRequest, rawSessionId: string) =>
    Effect.gen(function* () {
      if (request.method !== "GET" || request.headers.upgrade?.toLowerCase() !== "websocket") {
        return HttpServerResponse.empty({ status: 426, headers: { upgrade: "websocket" } });
      }
      if (options.wsKeys === undefined) {
        return jsonResponse({ error: "unknown browser-bridge path" }, 404);
      }
      let sessionId: string;
      try {
        sessionId = decodeURIComponent(rawSessionId);
      } catch {
        return jsonResponse({ error: "invalid session id" }, 400);
      }
      const url = new URL(request.originalUrl, options.publicOrigin);
      const ticket = url.searchParams.get("ticket") ?? "";
      const keys = yield* options.wsKeys;
      const now = yield* Clock.currentTimeMillis;
      const verified =
        ticket.length === 0
          ? Option.none()
          : yield* verifyBrowserWsTicket(keys, ticket, sessionId, now);
      if (Option.isNone(verified)) {
        return jsonResponse(
          { error: HOSTED_BROWSER_UNAUTHORIZED_MESSAGE, code: "unauthorized" },
          401,
        );
      }
      const principal: BridgePrincipal = {
        userId: verified.value.userId,
        ...(verified.value.organizationId !== undefined
          ? { organizationId: verified.value.organizationId }
          : {}),
      };
      if (options.verifyCredentialActive !== undefined) {
        const ref = verified.value.credentialRef;
        const state =
          ref === undefined ? "inactive" : yield* options.verifyCredentialActive(ref, principal);
        if (state === "unavailable") return unavailableResponse();
        if (state === "inactive") {
          return jsonResponse(
            { error: HOSTED_BROWSER_UNAUTHORIZED_MESSAGE, code: "unauthorized" },
            401,
          );
        }
      }
      url.searchParams.delete("ticket");
      const headers = new Headers();
      for (const [key, value] of Object.entries(stripInternalHeaders(request.headers))) {
        if (value !== undefined) headers.set(key, value);
      }
      headers.set(INTERNAL_PRINCIPAL_HEADER, JSON.stringify(principal));
      headers.set(INTERNAL_WS_NONCE_HEADER, verified.value.nonce);
      if (verified.value.credentialRef !== undefined) {
        headers.set(INTERNAL_WS_CREDENTIAL_HEADER, verified.value.credentialRef);
      }
      // external: Alchemy's stub fetch forwards the native request URL, so rebuild it without the ticket.
      const forwarded = HttpServerRequest.fromWeb(
        new Request(url.toString(), { method: "GET", headers }),
      );
      return yield* channels
        .getByName(browserChannelKey(principal))
        .fetch(forwarded)
        .pipe(Effect.catch(() => Effect.succeed(bridgeUnavailableResponse())));
    });

  const withWebSocketTicket = (
    response: HttpServerResponse.HttpServerResponse,
    principal: BridgePrincipal,
    credentialRef: string | undefined,
  ) =>
    Effect.gen(function* () {
      if (options.wsKeys === undefined) return response;
      const web = HttpServerResponse.toWeb(response);
      const text = yield* Effect.promise(() => web.text());
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          return HttpServerResponse.fromWeb(new Response(text, web));
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return HttpServerResponse.fromWeb(new Response(text, web));
      }
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : undefined;
      if (sessionId === undefined) return HttpServerResponse.fromWeb(new Response(text, web));
      const keys = yield* options.wsKeys;
      const now = yield* Clock.currentTimeMillis;
      const wsTicket = yield* signBrowserWsTicket(keys, {
        userId: principal.userId,
        ...(principal.organizationId !== undefined
          ? { organizationId: principal.organizationId }
          : {}),
        sessionId,
        nonce: crypto.randomUUID(),
        exp: now + BROWSER_WS_TICKET_TTL_MS,
        ...(credentialRef !== undefined ? { credentialRef } : {}),
      });
      return jsonResponse({
        ...body,
        wsPath: `/api/browser-bridge/session/${encodeURIComponent(sessionId)}/ws`,
        wsTicket,
        wsMaxAgeMs: BROWSER_WS_MAX_AGE_MS,
        wsDrain: true,
      });
    });

  const api = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const wsMatch = new URL(request.originalUrl, options.publicOrigin).pathname.match(
      WS_PATH_PATTERN,
    );
    if (wsMatch !== null) return yield* webSocket(request, wsMatch[1] ?? "");
    const headers = new Headers();
    for (const [key, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers.set(key, value);
    }
    const pathname = new URL(request.originalUrl, options.publicOrigin).pathname;
    const auth = yield* authenticateBrowserBearer(headers, {
      browserMcp: isBrowserMcpRequest(request.method, pathname),
    }).pipe(
      Effect.map(normalizeChannelAuth),
      Effect.orElseSucceed((): BridgeAuth => ({ principal: null, unavailable: true })),
    );
    if (auth.unavailable === true) return unavailableResponse();
    if (auth.principal === null) {
      const refusal = auth.refusal;
      return jsonResponse(
        {
          error: refusal?.error ?? HOSTED_BROWSER_UNAUTHORIZED_MESSAGE,
          code: refusal?.code ?? "unauthorized",
        },
        refusal?.status ?? 401,
      );
    }
    const principal = auth.principal;
    const channel = channels.getByName(browserChannelKey(principal));
    if (
      isBrowserMcpRequest(request.method, pathname) &&
      options.verifyCredentialActive !== undefined &&
      channel.activeCredentials !== undefined &&
      channel.revokeSession !== undefined
    ) {
      const active = yield* channel.activeCredentials(principal).pipe(Effect.option);
      if (Option.isNone(active)) return bridgeUnavailableResponse();
      const verifyCredentialActive = options.verifyCredentialActive;
      const checked = yield* Effect.forEach(active.value, (item) =>
        (item.credentialRef === undefined
          ? Effect.succeed("inactive" as const)
          : verifyCredentialActive(item.credentialRef, principal)
        ).pipe(Effect.map((state) => ({ sessionId: item.sessionId, state }))),
      );
      if (checked.some((item) => item.state === "unavailable")) return unavailableResponse();
      for (const item of checked) {
        if (item.state === "inactive") {
          yield* channel.revokeSession(principal, item.sessionId).pipe(Effect.ignore);
        }
      }
    }
    const forwarded = request.modify({
      headers: HttpHeaders.fromInput({
        ...stripInternalHeaders(request.headers),
        [INTERNAL_PRINCIPAL_HEADER]: JSON.stringify(principal),
      }),
    });
    const forwardedResponse = yield* channel
      .fetch(forwarded)
      .pipe(Effect.catch(() => Effect.succeed(bridgeUnavailableResponse())));
    const sessionOpened =
      request.method === "POST" &&
      pathname === "/api/browser-bridge/session" &&
      forwardedResponse.status === 200;
    const response = sessionOpened
      ? yield* withWebSocketTicket(
          forwardedResponse,
          principal,
          "credentialRef" in auth ? auth.credentialRef : undefined,
        )
      : forwardedResponse;
    if (sessionOpened && options.onSessionOpened !== undefined) {
      const work = options.onSessionOpened(principal).pipe(Effect.ignore);
      if (options.scheduleBackground !== undefined) {
        yield* options.scheduleBackground(work);
      } else {
        yield* work;
      }
    }
    return response;
  });

  const sessions = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const web = yield* HttpServerRequest.toWeb(request);
    const auth = yield* authenticateBrowserPage(web).pipe(
      Effect.orElseSucceed((): BridgeAuth => ({ principal: null, unavailable: true })),
    );
    if (auth.unavailable === true) return unavailableResponse();
    if (auth.principal === null) {
      const refusal = auth.refusal;
      return jsonResponse(
        {
          error: refusal?.error ?? "Sign in to see connected browsers.",
          code: refusal?.code ?? "unauthorized",
        },
        refusal?.status ?? 401,
      );
    }
    const listed = yield* channels
      .getByName(browserChannelKey(auth.principal))
      .listPublic(auth.principal)
      .pipe(Effect.option);
    if (Option.isNone(listed)) return bridgeUnavailableResponse();
    return jsonResponse(listed.value, 200);
  });

  const disconnectSession = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const web = yield* HttpServerRequest.toWeb(request);
    if (!sameOriginBrowserMutation(web, options.allowedOrigins)) {
      return jsonResponse(
        {
          error: "Cross-origin browser disconnect is not allowed.",
          code: "forbidden",
        },
        403,
      );
    }
    const auth = yield* authenticateBrowserPage(web).pipe(
      Effect.orElseSucceed((): BridgeAuth => ({ principal: null, unavailable: true })),
    );
    if (auth.unavailable === true) return unavailableResponse();
    if (auth.principal === null) {
      const refusal = auth.refusal;
      return jsonResponse(
        {
          error: refusal?.error ?? "Sign in to manage connected browsers.",
          code: refusal?.code ?? "unauthorized",
        },
        refusal?.status ?? 401,
      );
    }
    const pathname = new URL(web.url).pathname;
    const prefix = "/browsers/sessions/";
    const rawId = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "";
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(rawId);
    } catch {
      return jsonResponse({ error: "malformed session id" }, 400);
    }
    if (!sessionId || sessionId.includes("/")) {
      return jsonResponse({ error: "malformed session id" }, 400);
    }
    const removed = yield* channels
      .getByName(browserChannelKey(auth.principal))
      .closeSession(auth.principal, sessionId)
      .pipe(
        Effect.map(Option.some),
        Effect.catchCause(() => Effect.succeed(Option.none<boolean>())),
      );
    if (Option.isNone(removed)) return bridgeUnavailableResponse();
    return jsonResponse({ ok: removed.value, removed: removed.value }, removed.value ? 200 : 404);
  });

  const page = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const web = yield* HttpServerRequest.toWeb(request);
    const auth = yield* authenticateBrowserPage(web).pipe(
      Effect.orElseSucceed((): BridgeAuth => ({ principal: null, unavailable: true })),
    );
    if (auth.unavailable === true) return unavailableResponse();
    const principal = auth.principal;
    const destination = yield* browserDashboard(web, principal);
    if (destination !== null) return HttpServerResponse.redirect(destination);
    if (principal !== null && principal.organizationId === undefined) {
      return HttpServerResponse.redirect("/");
    }
    let list: readonly PublicSession[] = [];
    let now = yield* Clock.currentTimeMillis;
    if (principal !== null && principal.organizationId !== undefined) {
      const listed = yield* channels
        .getByName(browserChannelKey(principal))
        .listPublic(principal)
        .pipe(Effect.option);
      if (Option.isSome(listed)) {
        list = listed.value.sessions;
        now = listed.value.now;
      }
    }
    const { renderBrowsersPage } = yield* Effect.promise(
      () => import("@executor-js/browser-bridge"),
    );
    const html = renderBrowsersPage({
      signedIn: principal !== null,
      sessions: list,
      origin: options.publicOrigin,
      now,
    });
    return HttpServerResponse.fromWeb(
      new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        },
      }),
    );
  });

  const apiHostRedirect = redirectTo(options.dashboardOrigin, 307);

  return {
    api,
    sessions,
    disconnectSession,
    page,
    apiHostRedirect,
    routes: Layer.mergeAll(
      HttpRouter.add("*", "/api/browser-bridge/*", api),
      HttpRouter.add("GET", "/browsers/sessions", sessions),
      HttpRouter.add("DELETE", "/browsers/sessions/:sessionId", disconnectSession),
      HttpRouter.add("GET", "/browsers", page),
    ),
    apiHostRoutes: Layer.mergeAll(
      HttpRouter.add("*", "/api/browser-bridge/*", api),
      HttpRouter.add("GET", "/browsers", apiHostRedirect),
    ),
  };
};

export const cloudBrowserChannel = (options: {
  readonly dashboardOrigin: string;
  readonly publicOrigin: string;
  readonly allowedOrigins: readonly string[];
  readonly onSessionOpened?: (principal: BridgePrincipal) => Effect.Effect<void>;
  readonly wsKeys?: Effect.Effect<McpSessionKeys>;
  readonly verifyCredentialActive?: (
    credentialRef: string,
    principal: BridgePrincipal,
  ) => Effect.Effect<BrowserCredentialState>;
}) =>
  Effect.gen(function* () {
    const channels = yield* BrowserChannel.from(BrowserBridge);
    const environment = yield* Cloudflare.WorkerEnvironment;
    const placementHint = doLocationHintFromEnv(environment as Record<string, unknown>);
    const clients: BrowserChannelClients<never> = {
      getByName: (name) => {
        const stub = channels.getByName(name, placementHint);
        return {
          fetch: (request) => stub.fetch(request).pipe(Effect.provide(RuntimeContext.phantom)),
          listPublic: (principal) =>
            stub.listPublic(principal).pipe(Effect.provide(RuntimeContext.phantom)),
          closeSession: (principal, sessionId) =>
            stub.closeSession(principal, sessionId).pipe(Effect.provide(RuntimeContext.phantom)),
          activeCredentials: (principal) =>
            stub.activeCredentials(principal).pipe(Effect.provide(RuntimeContext.phantom)),
          revokeSession: (principal, sessionId) =>
            stub.revokeSession(principal, sessionId).pipe(Effect.provide(RuntimeContext.phantom)),
        };
      },
    };
    return cloudBrowserRoutes(clients, {
      ...options,
      scheduleBackground: (work) =>
        Effect.gen(function* () {
          const execution = yield* Cloudflare.WorkerExecutionContext;
          yield* execution.waitUntil(work);
        }).pipe(Effect.provide(RuntimeContext.phantom)),
    });
  });
