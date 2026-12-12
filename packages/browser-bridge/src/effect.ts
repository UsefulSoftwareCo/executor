import { Clock, Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  sameOriginBrowserMutation,
  type BridgePrincipal,
  type BrowserBridgeConfig,
} from "./contracts/protocol.ts";
import type { BridgeAuth, BridgeAuthRefusal } from "./contracts/service.ts";
import { makeBrowserBridge } from "./implementation/bridge.ts";
import { renderBrowsersPage } from "./implementation/page.ts";

export { sameOriginBrowserMutation };
export type { BridgeAuth, BridgeAuthRefusal };

interface BrowserChannel<ApiE, ApiR, PageE, PageR, LocateR> {
  readonly api: (request: Request) => Effect.Effect<BridgeAuth, ApiE, ApiR>;
  readonly page: (request: Request) => Effect.Effect<BridgeAuth, PageE, PageR>;
  readonly locate?: (
    request: Request,
    principal: BridgePrincipal | null,
  ) => Effect.Effect<string | null, never, LocateR>;
}

// external: an omitted locate is a separate overload. One optional callback
// infers its requirement as unknown, and the local server's handler would demand it.
const browserBridgeLayer = <ApiE, ApiR, PageE, PageR, LocateR>(
  authenticate: BrowserChannel<ApiE, ApiR, PageE, PageR, LocateR>,
  config?: BrowserBridgeConfig,
) =>
  Layer.unwrap(
    Effect.acquireRelease(makeBrowserBridge(config), (bridge) =>
      bridge.closeAll("server shutting down"),
    ).pipe(
      Effect.map((bridge) => {
        const unavailable = () =>
          HttpServerResponse.fromWeb(
            new Response(
              JSON.stringify({ error: "Executor could not check the credential. Try again." }),
              {
                status: 503,
                headers: { "content-type": "application/json", "cache-control": "no-store" },
              },
            ),
          );
        const api = Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const web = yield* HttpServerRequest.toWeb(request);
          const auth = yield* authenticate
            .api(web)
            .pipe(Effect.orElseSucceed((): BridgeAuth => ({ principal: null, unavailable: true })));
          if (auth.unavailable) return unavailable();
          const response = yield* bridge.handle(web, auth.principal, auth.refusal);
          return HttpServerResponse.fromWeb(response);
        });
        const readPage = Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const web = yield* HttpServerRequest.toWeb(request);
          const auth = yield* authenticate
            .page(web)
            .pipe(Effect.orElseSucceed((): BridgeAuth => ({ principal: null, unavailable: true })));
          return { web, auth };
        });
        const sessions = Effect.gen(function* () {
          const { auth } = yield* readPage;
          if (auth.unavailable) return unavailable();
          if (auth.principal === null) {
            const refusal = auth.refusal;
            return HttpServerResponse.fromWeb(
              new Response(
                JSON.stringify({
                  error: refusal?.error ?? "Sign in to see connected browsers.",
                  code: refusal?.code ?? "unauthorized",
                }),
                {
                  status: refusal?.status ?? 401,
                  headers: { "content-type": "application/json", "cache-control": "no-store" },
                },
              ),
            );
          }
          const list = yield* bridge.listPublic(auth.principal);
          const now = yield* Clock.currentTimeMillis;
          return HttpServerResponse.fromWeb(
            new Response(JSON.stringify({ sessions: list, now }), {
              headers: { "content-type": "application/json", "cache-control": "no-store" },
            }),
          );
        });
        const page = Effect.gen(function* () {
          const { web, auth } = yield* readPage;
          if (auth.unavailable) return unavailable();
          const principal = auth.principal;
          const destination =
            authenticate.locate === undefined ? null : yield* authenticate.locate(web, principal);
          if (destination !== null) return HttpServerResponse.redirect(destination);
          const list = principal ? yield* bridge.listPublic(principal) : [];
          const now = yield* Clock.currentTimeMillis;
          const html = renderBrowsersPage({
            signedIn: principal !== null,
            sessions: list,
            origin: config?.publicOrigin ?? new URL(web.url).origin,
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
        const disconnectSession = Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const web = yield* HttpServerRequest.toWeb(request);
          if (!sameOriginBrowserMutation(web, config?.allowedOrigins)) {
            return HttpServerResponse.fromWeb(
              new Response(
                JSON.stringify({
                  error: "Cross-origin browser disconnect is not allowed.",
                  code: "forbidden",
                }),
                {
                  status: 403,
                  headers: { "content-type": "application/json", "cache-control": "no-store" },
                },
              ),
            );
          }
          const auth = yield* authenticate
            .page(web)
            .pipe(Effect.orElseSucceed((): BridgeAuth => ({ principal: null, unavailable: true })));
          if (auth.unavailable) return unavailable();
          if (auth.principal === null) {
            const refusal = auth.refusal;
            return HttpServerResponse.fromWeb(
              new Response(
                JSON.stringify({
                  error: refusal?.error ?? "Sign in to manage connected browsers.",
                  code: refusal?.code ?? "unauthorized",
                }),
                {
                  status: refusal?.status ?? 401,
                  headers: { "content-type": "application/json", "cache-control": "no-store" },
                },
              ),
            );
          }
          const pathname = new URL(web.url).pathname;
          const prefix = "/browsers/sessions/";
          const rawId = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "";
          let sessionId: string;
          try {
            sessionId = decodeURIComponent(rawId);
          } catch {
            return HttpServerResponse.fromWeb(
              new Response(JSON.stringify({ error: "malformed session id" }), {
                status: 400,
                headers: { "content-type": "application/json", "cache-control": "no-store" },
              }),
            );
          }
          if (!sessionId || sessionId.includes("/")) {
            return HttpServerResponse.fromWeb(
              new Response(JSON.stringify({ error: "malformed session id" }), {
                status: 400,
                headers: { "content-type": "application/json", "cache-control": "no-store" },
              }),
            );
          }
          const removed = yield* bridge.closeSession(auth.principal, sessionId).pipe(
            Effect.map((value) => ({ ok: true as const, value })),
            Effect.catchCause(() => Effect.succeed({ ok: false as const })),
          );
          if (!removed.ok) {
            return HttpServerResponse.fromWeb(
              new Response(
                JSON.stringify({ error: "Could not save browser disconnect state. Try again." }),
                {
                  status: 503,
                  headers: { "content-type": "application/json", "cache-control": "no-store" },
                },
              ),
            );
          }
          return HttpServerResponse.fromWeb(
            new Response(JSON.stringify({ ok: removed.value, removed: removed.value }), {
              status: removed.value ? 200 : 404,
              headers: { "content-type": "application/json", "cache-control": "no-store" },
            }),
          );
        });
        // external: HttpRouter treats a path ending in /* as also matching the path without the suffix.
        return Layer.mergeAll(
          HttpRouter.add("*", "/api/browser-bridge/*", api),
          HttpRouter.add("GET", "/browsers/sessions", sessions),
          HttpRouter.add("DELETE", "/browsers/sessions/:sessionId", disconnectSession),
          HttpRouter.add("GET", "/browsers", page),
        );
      }),
    ),
  );

type BrowserChannelAuth<ApiE, ApiR, PageE, PageR> = {
  readonly api: BrowserChannel<ApiE, ApiR, PageE, PageR, never>["api"];
  readonly page: BrowserChannel<ApiE, ApiR, PageE, PageR, never>["page"];
};

export function browserBridgeRoutes<ApiE, ApiR, PageE, PageR>(
  authenticate: BrowserChannelAuth<ApiE, ApiR, PageE, PageR>,
  config?: BrowserBridgeConfig,
): ReturnType<typeof browserBridgeLayer<ApiE, ApiR, PageE, PageR, never>>;
export function browserBridgeRoutes<ApiE, ApiR, PageE, PageR, LocateR>(
  authenticate: BrowserChannelAuth<ApiE, ApiR, PageE, PageR> & {
    readonly locate: (
      request: Request,
      principal: BridgePrincipal | null,
    ) => Effect.Effect<string | null, never, LocateR>;
  },
  config?: BrowserBridgeConfig,
): ReturnType<typeof browserBridgeLayer<ApiE, ApiR, PageE, PageR, LocateR>>;
export function browserBridgeRoutes(
  authenticate: {
    readonly api: (request: Request) => Effect.Effect<BridgeAuth, unknown, unknown>;
    readonly page: (request: Request) => Effect.Effect<BridgeAuth, unknown, unknown>;
    readonly locate?: (
      request: Request,
      principal: BridgePrincipal | null,
    ) => Effect.Effect<string | null, never, unknown>;
  },
  config?: BrowserBridgeConfig,
): unknown {
  // external: the overloads type both shapes. This implementation only forwards them.
  return browserBridgeLayer(authenticate, config);
}
