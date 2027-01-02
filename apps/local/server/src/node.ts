import { createServer } from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ScheduleHostReady } from "@executor-js/sdk/scheduling";
import {
  LocalHelperGuard,
  localTelemetry,
  type LocalTelemetryOptions,
} from "@executor-js/telemetry/local";
import { Deferred, Effect, Layer, Option, Redacted, Ref, Schema, Scope } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { NetAddress } from "effect/net";
import { AuthForbidden, LocalConfigurationError } from "./contracts/auth.ts";
import type { ServerConfig } from "./contracts/config.ts";
import type { LocalServerOptions } from "./contracts/server.ts";
export type { LocalServerOptions, LocalWeb } from "./contracts/server.ts";
import {
  ServiceChallenge,
  ServiceFailed,
  ServiceInfo,
  serviceInfoPath,
  serviceStopPath,
} from "./contracts/service.ts";
import { StartupFailed } from "./contracts/startup.ts";
import {
  bearerMatches,
  localRequest,
  makeLocalAuth,
  pairingUrl,
  type LocalAuth,
} from "./implementation/auth.ts";
import { localApi } from "./implementation/server.ts";
import { lockDataDirectory, serviceProof, serviceVersion } from "./implementation/service-files.ts";
import { closeStarted } from "./implementation/exit-line.ts";
import { startupPhase } from "./implementation/startup-diagnostics.ts";
import { refusedBeforeTheEnd } from "./implementation/unread-upload.ts";

// external: Each detached shell leads a new session. Its one background reader belongs to that
// private group, so even after exec or a helper exit the group number cannot be reused
// under it. Only the server holds the other end of fd 4. Do not keep any of workerd's
// config, output or readiness pipes open in the reader. The helper itself replaces the
// leader, preserving its PID, exit status and normal scope shutdown.
export const withHelperGuard = Effect.provideService(
  LocalHelperGuard,
  process.platform === "linux" || process.platform === "darwin"
    ? `(read -r unused <&4; kill -"$0" -$$) </dev/null >/dev/null 2>&1 3>&- &
exec 4<&-
exec "$@"`
    : undefined,
);

export const localServices = (directory: string, options: LocalTelemetryOptions = {}) =>
  Layer.mergeAll(
    localTelemetry(directory, "executor-local", options).pipe(Layer.provide(NodeServices.layer)),
    NodeHttpServer.layerHttpServices,
    NodeCrypto.layerSecureRandom,
    NodeCrypto.layerDigest,
  );
export type LocalServices = Layer.Success<ReturnType<typeof localServices>>;

export type LocalHandler = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unknown,
  HttpServerRequest.HttpServerRequest | Scope.Scope | LocalServices
>;

const noStore = { "cache-control": "no-store" };
const unavailable = () =>
  HttpServerResponse.empty({ status: 503, headers: { ...noStore, "retry-after": "1" } });
const forbidden = () => Effect.succeed(HttpServerResponse.empty({ status: 403 }));
const at = (url: string, path: string) => url === path || url.startsWith(`${path}?`);

export const listenLocal = (options: {
  readonly port: number;
  readonly password: Redacted.Redacted<string> | undefined;
}) =>
  Effect.gen(function* () {
    const id = globalThis.crypto.randomUUID();
    const version = yield* serviceVersion;
    const product = yield* Ref.make(Option.none<LocalHandler>());
    const stopping = yield* Deferred.make<string>();
    const closing = yield* Ref.make(false);
    const waiting = yield* Ref.make<string | undefined>(undefined);
    const socket = yield* Effect.sync(() => createServer());
    const server = yield* NodeHttpServer.make(() => socket, {
      host: "127.0.0.1",
      port: options.port,
      gracefulShutdownTimeout: 1_000,
    }).pipe(startupPhase("listen"));
    if (!NetAddress.isInetAddressV4(server.address))
      return yield* new StartupFailed({ stage: "listen" });
    const port = server.address.port;
    const loopback = localRequest(port).pipe(
      Effect.filterOrFail(
        (request) => request.headers.origin === undefined,
        () => new AuthForbidden(),
      ),
    );
    const info = Effect.gen(function* () {
      const request = yield* loopback;
      const status =
        (yield* Deferred.isDone(stopping)) || (yield* Ref.get(closing))
          ? "stopping"
          : Option.isSome(yield* Ref.get(product))
            ? "ready"
            : "starting";
      const ready = status === "ready";
      const reason = status === "starting" ? yield* Ref.get(waiting) : undefined;
      const challenge = Schema.decodeUnknownOption(ServiceChallenge)(
        new URL(request.url, "http://127.0.0.1").searchParams.get("challenge"),
      );
      const proof =
        Option.isSome(challenge) && options.password !== undefined
          ? { proof: yield* serviceProof(Redacted.value(options.password), challenge.value) }
          : {};
      return HttpServerResponse.jsonUnsafe(
        ServiceInfo.make({
          id,
          version,
          pid: process.pid,
          status,
          ...(reason === undefined ? {} : { waiting: reason }),
          ...proof,
        }),
        {
          status: ready ? 200 : 503,
          headers: ready ? noStore : { ...noStore, "retry-after": "1" },
        },
      );
    }).pipe(Effect.catchTag("AuthForbidden", forbidden));
    const stop = Effect.gen(function* () {
      const request = yield* loopback;
      if (!bearerMatches(request.headers.authorization, [options.password]))
        return HttpServerResponse.empty({ status: 401, headers: noStore });
      yield* Effect.addFinalizer(() => Deferred.succeed(stopping, "stop requested"));
      return HttpServerResponse.empty({ status: 202, headers: noStore });
    }).pipe(Effect.catchTag("AuthForbidden", forbidden));
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (
          at(request.url, serviceInfoPath) &&
          (request.method === "GET" || request.method === "HEAD")
        )
          return yield* info;
        if (at(request.url, serviceStopPath) && request.method === "POST") return yield* stop;
        const handler = yield* Ref.get(product);
        return Option.isSome(handler) ? yield* handler.value : unavailable();
      }).pipe(refusedBeforeTheEnd),
    ).pipe(Effect.provideService(HttpServer.HttpServer, server));
    return {
      id,
      version,
      port,
      url: `http://127.0.0.1:${port}`,
      waiting: (message: string | undefined) => Ref.set(waiting, message),
      ready: (handler: LocalHandler) =>
        Effect.gen(function* () {
          yield* Ref.set(product, Option.some(handler));
          yield* Effect.addFinalizer(() =>
            Effect.sync(closeStarted).pipe(
              Effect.andThen(Ref.set(closing, true)),
              Effect.andThen(Ref.set(product, Option.none())),
              Effect.andThen(Effect.sync(() => socket.closeAllConnections())),
            ),
          );
        }),
      stop: (reason: string) => Deferred.succeed(stopping, reason).pipe(Effect.asVoid),
      stopped: Deferred.await(stopping),
    };
  });
export type LocalListener = Effect.Success<ReturnType<typeof listenLocal>>;

export { lockDataDirectory };
export { localConfiguration } from "./implementation/bootstrap.ts";
export { makeLocalAuth } from "./implementation/auth.ts";
export { makeLocalMcpOAuth } from "./implementation/mcp-oauth.ts";

export const composeLocalServer = (
  listener: LocalListener,
  settings: ServerConfig,
  options: LocalServerOptions,
) =>
  Effect.gen(function* () {
    yield* Effect.logInfo("Starting local server");
    yield* Effect.addFinalizer(() => Effect.logInfo("Local server stopped"));
    const config = { ...settings, port: listener.port };
    const authentication = yield* Deferred.make<
      LocalAuth,
      StartupFailed | LocalConfigurationError
    >();
    const dataAccepted = yield* Deferred.make<void>();
    yield* Deferred.await(dataAccepted).pipe(
      Effect.andThen(makeLocalAuth(globalThis.crypto, config.directory)),
      startupPhase("authentication"),
      Deferred.into(authentication),
      Effect.forkScoped,
    );
    const ready = yield* Deferred.make<void>();
    const handler = yield* HttpRouter.toHttpEffect(
      localApi(config, globalThis.crypto, Deferred.await(authentication), {
        ...options,
        dataAccepted,
        platform: { os: process.platform, arch: process.arch },
      }),
    ).pipe(Effect.provideService(ScheduleHostReady, Deferred.await(ready)));
    const auth = yield* Deferred.await(authentication);
    yield* listener.ready(handler);
    yield* Deferred.succeed(ready, undefined);
    yield* Effect.logInfo("Local server ready").pipe(
      Effect.annotateLogs({ url: listener.url, diagnostics: `${config.directory}/diagnostics` }),
    );
    return {
      url: listener.url,
      issuePairingLink: auth.issue().pipe(
        Effect.map(({ token, expiresAt }) => ({
          url: pairingUrl(config.browserOrigin ?? listener.url, token),
          expiresAt,
        })),
      ),
    };
  }).pipe(startupPhase("composition"));

export const reportStartupFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) => {
      const annotations = Schema.is(StartupFailed)(error)
        ? {
            "startup.stage": error.stage,
            ...(error.database === undefined ? {} : { "startup.database": error.database }),
            ...(error.step === undefined ? {} : { "startup.step": error.step }),
            ...(error.buildFailure === undefined ? {} : { "startup.detail": error.buildFailure }),
            ...(error.helper === undefined
              ? {}
              : {
                  "startup.helper_exit_code": error.helper.exitCode,
                  "startup.helper_signal": error.helper.signal,
                  "startup.helper_output": error.helper.output.join("\n"),
                }),
            "error.type": "StartupFailed",
            ...(error.code === undefined ? {} : { "error.code": error.code }),
          }
        : Schema.is(LocalConfigurationError)(error) &&
            (error.reason === "older-data" || error.reason === "newer-data")
          ? {
              "startup.stage": "storage",
              "startup.reason": error.reason,
              "error.type": "LocalConfigurationError",
            }
          : Schema.is(ServiceFailed)(error) && error.reason === "port-in-use"
            ? {
                "startup.stage": "listen",
                "error.type": "ServiceFailed",
                "error.code": "EADDRINUSE",
              }
            : Schema.is(ServiceFailed)(error) && error.reason === "directory-in-use"
              ? { "startup.stage": "lock", "error.type": "ServiceFailed" }
              : undefined;
      return annotations === undefined
        ? Effect.void
        : Effect.logError("Local server startup failed").pipe(Effect.annotateLogs(annotations));
    }),
  );

export const startLocalServer = (settings: ServerConfig, options: LocalServerOptions) =>
  Effect.gen(function* () {
    const locked = yield* Deferred.make<Scope.Scope>();
    const services = yield* Layer.build(
      localServices(settings.directory, { collectorScope: Deferred.await(locked) }),
    );
    return yield* Effect.gen(function* () {
      const listener = yield* listenLocal({ port: settings.port, password: undefined });
      const held = yield* lockDataDirectory(settings.directory, { port: listener.port });
      yield* Deferred.succeed(locked, yield* Effect.scope);
      yield* held.lost.pipe(
        Effect.andThen(listener.stop("data directory lock lost")),
        Effect.forkScoped,
      );
      const server = yield* composeLocalServer(listener, settings, options);
      return { ...server, stopped: listener.stopped };
    }).pipe(reportStartupFailure, Effect.provideContext(services));
  }).pipe(withHelperGuard);
