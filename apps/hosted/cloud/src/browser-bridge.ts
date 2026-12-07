import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Layer, Option } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";
import { workerIdentity } from "./implementation/worker-identity.ts";
import { BrowserBridge } from "./infrastructure/browser-bridge-worker.ts";
import { BrowserChannel } from "./infrastructure/browser-channel.ts";
import {
  makeBrowserChannelObject,
  type DurableWebSocketsLike,
  type HibernatableSocketLike,
} from "./infrastructure/browser-channel-object.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { identityBindings } from "./infrastructure/release.ts";
import { cloudHosts } from "./infrastructure/stage.ts";
import {
  cloudObservability,
  cloudTelemetry,
  telemetryBindings,
} from "./infrastructure/telemetry.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";

interface NativeHibernation {
  acceptWebSocket(socket: never, tags?: string[]): void;
  getWebSockets(tag?: string): HibernatableSocketLike[];
  setWebSocketAutoResponse(pair?: never): void;
  getWebSocketAutoResponseTimestamp(socket: never): Date | null;
}

// external: workerd globals that the Worker's ambient types do not declare.
const workerdGlobals = globalThis as unknown as {
  readonly WebSocketPair: new () => [unknown, HibernatableSocketLike];
  readonly WebSocketRequestResponsePair: new (request: string, response: string) => unknown;
  readonly Response: new (
    body: null,
    init: { readonly status: number; readonly webSocket: unknown },
  ) => Response;
};

const nativeWebSockets = (raw: NativeHibernation): DurableWebSocketsLike => ({
  acceptWebSocket: (socket, tags) => raw.acceptWebSocket(socket as never, tags),
  getWebSockets: () => raw.getWebSockets(),
  setPingAutoResponse: () =>
    raw.setWebSocketAutoResponse(
      new workerdGlobals.WebSocketRequestResponsePair("ping", "pong") as never,
    ),
  getAutoResponseTimestamp: (socket) =>
    raw.getWebSocketAutoResponseTimestamp(socket as never)?.getTime() ?? null,
  createWebSocketPair: () => {
    const [client, server] = new workerdGlobals.WebSocketPair();
    return { client, server };
  },
  upgradeResponse: (client) =>
    HttpServerResponse.setBody(
      HttpServerResponse.empty({ status: 101 }),
      HttpBody.raw(new workerdGlobals.Response(null, { status: 101, webSocket: client })),
    ),
});

const browserChannel = Effect.gen(function* () {
  const hosts = yield* cloudHosts.pipe(Effect.orDie);
  const identity = yield* workerIdentity;
  const publicOrigin = hosts.resourceOrigins.api[0];
  const blockedOrigins = Array.from(
    new Set([
      hosts.browser,
      hosts.deployment,
      hosts.site,
      new URL(hosts.issuer).origin,
      ...hosts.resourceOrigins.api,
      ...hosts.resourceOrigins.mcp,
      ...Option.match(hosts.roles, {
        onNone: () => [] as readonly string[],
        onSome: (roles) => [
          roles.edge,
          roles.authKit,
          roles.origins.app,
          roles.origins.api,
          roles.origins.mcp,
        ],
      }),
    ]),
  );
  return Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    const object = yield* makeBrowserChannelObject({
      config: { publicOrigin, blockedOrigins },
      kv: state.storage.kv,
      identity,
      sockets: nativeWebSockets(state.raw as unknown as NativeHibernation),
    });
    return {
      ...object,
      webSocketMessage: (socket: Cloudflare.WebSocket, message: string | ArrayBuffer) =>
        object.webSocketMessage(socket.ws, message),
      webSocketClose: (socket: Cloudflare.WebSocket) => object.webSocketClose(socket.ws),
      webSocketError: (socket: Cloudflare.WebSocket) => object.webSocketError(socket.ws),
    };
  });
}).pipe(Effect.orDie);

export default BrowserBridge.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode("BrowserBridge", import.meta.url, workerBuild("browser-bridge"))),
      ...(yield* cloudObservability),
      workersDev: false,
      compatibility: {
        date: "2026-09-08",
        flags: [
          "nodejs_compat",
          "global_fetch_strictly_public",
          "enable_request_signal",
          "no_brotli_content_encoding",
        ],
      },
      env: {
        ...(yield* telemetryBindings("BrowserBridge")),
        ...(yield* identityBindings("BrowserBridge")),
      },
    };
  }),
  Effect.succeed({}).pipe(
    Effect.provide(Layer.mergeAll(BrowserChannel.make(browserChannel), cloudTelemetry)),
  ),
);
