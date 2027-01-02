/**
 * `executor serve`: this data directory's Executor server, in one of three modes.
 *
 * - `foreground` serves until interrupted and prints how to connect.
 * - `service` is the background service a client starts detached. It runs with its saved
 *   settings, prints nothing, and serves until asked to stop.
 * - `stdio` is a private server for one parent. It prints its URL as one JSON line once ready
 *   and stops when its standard input closes.
 *
 * Every mode listens before anything else and holds the data directory's lock before opening
 * storage; only a running Executor from before the background service, which holds no lock, is
 * checked first. Foreground and service servers register in `server.json`, so local clients share
 * them.
 * Adapted from OpenCode (MIT, Copyright (c) 2025 opencode).
 */
import { homedir } from "node:os";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import {
  Config,
  ConfigProvider,
  Console,
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schedule,
  Schema,
  Scope,
  Stdio,
  Stream,
} from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientResponse } from "effect/http";
import { listenPortConfig } from "../contracts/config.ts";
import { LocalConfigurationError, type LocalConfigurationReason } from "../contracts/auth.ts";
import {
  ServiceFailed,
  ServiceInfo,
  ServiceRefusal,
  ServiceWaiting,
  ServiceRegistration,
  serviceInfoPath,
  servicePasswordVariable,
} from "../contracts/service.ts";
import { StartupFailed } from "../contracts/startup.ts";
import {
  composeLocalServer,
  listenLocal,
  localServices,
  lockDataDirectory,
  reportStartupFailure,
  withHelperGuard,
  type LocalListener,
} from "../node.ts";
import { keyStorageSetting, localConfiguration } from "./bootstrap.ts";
import { ownProcess, ownProcessUnread } from "./process-identity.ts";
import {
  answersAs,
  readRegistration,
  readSettings,
  refuseEarlierServer,
  registeredServerRuns,
  removeRegistration,
  sameRegistration,
  serviceChallenge,
  serviceDirectory,
  writeRegistration,
} from "./service-files.ts";
import { updateNotice } from "./update-notice.ts";
import { requireWindowsRuntime } from "./windows-runtime.ts";

export type ServeMode = "foreground" | "service" | "stdio";

const inUse = (error: unknown) =>
  Schema.is(StartupFailed)(error) && error.stage === "listen" && error.code === "EADDRINUSE";

interface Listening {
  readonly port: number;
  readonly variable: boolean;
}

const portInUse = (listening: Listening, executor = false) =>
  new ServiceFailed({
    reason: "port-in-use",
    detail: String(listening.port),
    ...(listening.variable ? { variable: true } : {}),
    ...(executor ? { executor: true } : {}),
  });

const parentPassword = Config.schema(
  Schema.Redacted(Schema.String.check(Schema.isMinLength(32))),
  servicePasswordVariable,
).pipe(
  Effect.mapError(
    () =>
      new LocalConfigurationError({
        reason: "misconfigured",
        message: `\`executor serve --stdio\` needs ${servicePasswordVariable}: a password of at least 32 characters chosen by the process that starts it. Nothing was started.`,
      }),
  ),
);

const answering = (directory: string, url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const challenge = yield* serviceChallenge;
    const response = yield* client.get(`${url}${serviceInfoPath}?challenge=${challenge}`);
    const info = yield* HttpClientResponse.schemaBodyJson(ServiceInfo)(response).pipe(
      Effect.option,
    );
    if (Option.isNone(info)) return "foreign";
    const registration = yield* readRegistration(directory);
    return Option.isSome(registration) &&
      registration.value.url === url &&
      (yield* answersAs(registration.value, info.value, challenge))
      ? "registered"
      : "executor";
  }).pipe(
    Effect.timeout("1 second"),
    Effect.orElseSucceed(() => "silent" as const),
    Effect.provide(NodeHttpClient.layerNodeHttp),
  );

const listenOwn = (directory: string, listening: Listening, password: Redacted.Redacted<string>) =>
  listenLocal({ port: listening.port, password }).pipe(
    Effect.catchIf(inUse, () =>
      Effect.gen(function* () {
        const url = `http://127.0.0.1:${listening.port}`;
        const registration = yield* readRegistration(directory);
        if (Option.isNone(registration) || registration.value.url !== url)
          return yield* portInUse(listening);
        const answer = yield* answering(directory, url);
        return yield* answer === "registered" ||
        (answer === "silent" && (yield* registeredServerRuns(directory, registration.value)))
          ? new ServiceFailed({ reason: "directory-in-use", detail: directory, url })
          : portInUse(listening, answer === "executor");
      }),
    ),
  );

const listenService = (
  directory: string,
  listening: Listening,
  password: Redacted.Redacted<string>,
) =>
  Effect.gen(function* () {
    const { port } = listening;
    const scope = yield* Effect.scope;
    const attempt = Scope.fork(scope).pipe(
      Effect.flatMap((child) =>
        listenLocal({ port, password }).pipe(
          Scope.provide(child),
          Effect.onError(() => Scope.close(child, Exit.void)),
        ),
      ),
    );
    const first = yield* attempt.pipe(
      Effect.map(Option.some),
      Effect.catchIf(inUse, () => Effect.succeedNone),
    );
    if (Option.isSome(first)) return first.value;
    const url = `http://127.0.0.1:${port}`;
    let executor = false;
    const waited = yield* Effect.gen(function* () {
      const answer = yield* answering(directory, url);
      if (answer === "registered") return undefined;
      if (answer === "foreign") return yield* portInUse(listening);
      executor = answer === "executor";
      yield* Effect.sleep("100 millis");
      return yield* attempt;
    }).pipe(Effect.retry({ while: inUse }), Effect.timeoutOption("15 seconds"));
    if (Option.isNone(waited)) return yield* portInUse(listening, executor);
    return waited.value;
  });

const fileIdentity = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(file);
    return [
      info.dev,
      Option.getOrUndefined(info.ino),
      info.size,
      Option.getOrUndefined(info.mtime)?.getTime(),
    ].join(":");
  }).pipe(Effect.option);

const stopSignal = Effect.callback<void>((resume) => {
  const stopping = () => resume(Effect.void);
  process.once("SIGTERM", stopping);
  process.once("SIGINT", stopping);
  return Effect.sync(() => {
    process.off("SIGTERM", stopping);
    process.off("SIGINT", stopping);
  });
});

const register = (
  platform: string,
  directory: string,
  listener: LocalListener,
  password: Redacted.Redacted<string>,
  group: boolean,
) =>
  Effect.gen(function* () {
    const browserOrigin = yield* Config.String("EXECUTOR_BROWSER_ORIGIN").pipe(Config.option);
    const registration = ServiceRegistration.make({
      id: listener.id,
      version: listener.version,
      url: listener.url,
      ...(yield* ownProcess),
      password: Redacted.value(password),
      ...(group ? { group: true } : {}),
      ...(Option.isSome(browserOrigin) ? { browserOrigin: browserOrigin.value } : {}),
    });
    yield* writeRegistration(platform, directory, { ...registration, starting: true });
    const withdraw = removeRegistration(directory, registration).pipe(Effect.ignore);
    yield* Effect.addFinalizer(() => withdraw);
    yield* Effect.raceFirst(stopSignal, Effect.asVoid(listener.stopped)).pipe(
      Effect.andThen(withdraw),
      Effect.forkScoped,
    );
    const owned = readRegistration(directory).pipe(
      Effect.map(
        (current) =>
          Option.isSome(current) &&
          sameRegistration(current.value, registration) &&
          current.value.password === registration.password,
      ),
    );
    yield* owned.pipe(
      Effect.repeat({ schedule: Schedule.spaced("5 seconds"), while: (owns) => owns }),
      Effect.andThen(Effect.logWarning("Local server registration was replaced or removed")),
      Effect.andThen(listener.stop("registration replaced")),
      Effect.forkScoped,
    );
    const fs = yield* FileSystem.FileSystem;
    const executable = yield* fs.realPath(process.execPath).pipe(Effect.option);
    const started = Option.isSome(executable)
      ? yield* fileIdentity(executable.value)
      : Option.none<string>();
    const unchanged = Effect.gen(function* () {
      if (Option.isNone(executable) || Option.isNone(started)) return false;
      const current = yield* fileIdentity(executable.value);
      return Option.isSome(current) && current.value === started.value;
    });
    yield* unchanged.pipe(
      Effect.repeat({ schedule: Schedule.spaced("5 seconds"), while: (same) => same }),
      Effect.andThen(
        Effect.logWarning("Local server executable was replaced or removed").pipe(
          Effect.annotateLogs({ executable: process.execPath }),
        ),
      ),
      Effect.andThen(listener.stop("executable replaced")),
      Effect.forkScoped,
    );
    return owned.pipe(
      Effect.flatMap((owns) =>
        owns ? writeRegistration(platform, directory, registration) : Effect.void,
      ),
      Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 20 }),
      Effect.catch((error) =>
        Effect.logWarning("Local server registration still says that the server is starting").pipe(
          Effect.annotateLogs({ detail: error.message }),
        ),
      ),
    );
  });

const reportRefusal =
  (mode: ServeMode) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((error) => {
        const reason: LocalConfigurationReason | undefined = Schema.is(LocalConfigurationError)(
          error,
        )
          ? error.reason
          : Schema.is(ServiceFailed)(error) && error.reason === "directory-in-use"
            ? "locked"
            : undefined;
        if (mode === "foreground" || reason === undefined) return Effect.void;
        return Schema.encodeEffect(ServiceRefusal)({ executorService: "refused", reason }).pipe(
          Effect.flatMap(Console.error),
          Effect.ignore,
        );
      }),
    );

const reportWaiting = (mode: ServeMode, listener: LocalListener) => (message: string) => {
  switch (mode) {
    case "foreground":
      return Effect.andThen(Console.error(message), listener.waiting(message));
    case "service":
      return listener.waiting(message);
    case "stdio":
      return Schema.encodeEffect(ServiceWaiting)({ executorService: "waiting", message }).pipe(
        Effect.flatMap(Console.error),
        Effect.ignore,
      );
  }
};

const inputClosedReason = "standard input closed";
const inputClosed = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  yield* stdio.stdin.pipe(Stream.runDrain, Effect.ignore);
  return inputClosedReason;
});

const holderUrl = (directory: string) =>
  Effect.gen(function* () {
    const registration = yield* readRegistration(directory);
    if (Option.isNone(registration)) return undefined;
    const { url } = registration.value;
    const answer = yield* answering(directory, url);
    return answer === "registered" ||
      (answer === "silent" && (yield* registeredServerRuns(directory, registration.value)))
      ? url
      : undefined;
  });

const uptimeMs = () => Math.round(process.uptime() * 1_000);

interface ServeOptions {
  readonly mode: ServeMode;
  readonly platform: string;
  readonly entry?: string;
  readonly cliMs?: number;
}

const serve = (
  options: ServeOptions,
  loadedMs: number,
  directory: string,
  listening: Listening,
  password: Redacted.Redacted<string>,
) =>
  Effect.gen(function* () {
    yield* Effect.forkScoped(ownProcess);
    yield* requireWindowsRuntime.pipe(reportRefusal(options.mode));
    yield* keyStorageSetting.pipe(reportRefusal(options.mode));
    const settingsMs = uptimeMs();
    const locked = yield* Deferred.make<Scope.Scope>();
    const services = yield* Layer.build(
      localServices(directory, {
        stderr: options.mode === "foreground",
        collectorScope: Deferred.await(locked),
      }),
    );
    return yield* Effect.gen(function* () {
      const servicesMs = uptimeMs();
      yield* Effect.logInfo("Local server diagnostics ready").pipe(
        Effect.annotateLogs({
          ...(options.cliMs === undefined ? {} : { "startup.cli_ms": options.cliMs }),
          "startup.server_load_ms": loadedMs - (options.cliMs ?? 0),
          "startup.settings_ms": settingsMs - loadedMs,
          "startup.services_ms": servicesMs - settingsMs,
          "startup.elapsed_ms": servicesMs,
        }),
      );
      yield* ownProcessUnread.pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (error) =>
              Effect.logWarning("This server could not read its own start time").pipe(
                Effect.annotateLogs({ detail: error.detail }),
                Effect.andThen(
                  options.mode === "foreground"
                    ? Effect.void
                    : Console.error(
                        `Executor could not read this server's start time (${error.detail}). Another Executor takes over its data directory only 30 seconds after it stops refreshing its lock.`,
                      ),
                ),
              ),
          }),
        ),
        Effect.forkScoped,
      );
      if (options.mode === "service")
        yield* Effect.try(() => process.chdir(homedir())).pipe(
          Effect.catch(() =>
            Effect.logWarning("Background server could not change to the home directory"),
          ),
        );
      yield* refuseEarlierServer(directory).pipe(reportRefusal(options.mode));
      const checkedMs = uptimeMs();
      const listener =
        options.mode === "service"
          ? yield* listenService(directory, listening, password)
          : yield* listenOwn(directory, listening, password);
      if (listener === undefined)
        return yield* Effect.logInfo("This directory's background server is already running");
      const listeningMs = uptimeMs();
      const held = yield* lockDataDirectory(directory, { port: listener.port }).pipe(
        Effect.catchIf(
          (error) => Schema.is(ServiceFailed)(error) && error.reason === "directory-in-use",
          (error) =>
            holderUrl(directory).pipe(
              Effect.flatMap((url) =>
                Effect.fail(
                  url === undefined
                    ? error
                    : new ServiceFailed({ reason: "directory-in-use", detail: directory, url }),
                ),
              ),
            ),
        ),
        reportRefusal(options.mode),
      );
      const lockedMs = uptimeMs();
      yield* Effect.logInfo("Local server data directory locked").pipe(
        Effect.annotateLogs({
          "startup.server_check_ms": checkedMs - servicesMs,
          "startup.listen_ms": listeningMs - checkedMs,
          "startup.lock_ms": lockedMs - listeningMs,
          "startup.elapsed_ms": lockedMs,
        }),
      );
      yield* Deferred.succeed(locked, yield* Effect.scope);
      yield* held.lost.pipe(
        Effect.andThen(listener.stop("data directory lock lost")),
        Effect.forkScoped,
      );
      const registeredReady =
        options.mode === "stdio"
          ? Effect.void
          : yield* register(
              options.platform,
              directory,
              listener,
              password,
              options.mode === "service",
            );
      const registeredMs = uptimeMs();
      const configured = yield* Effect.raceFirst(
        localConfiguration(options.platform, {
          service: options.mode === "service",
          report: reportWaiting(options.mode, listener),
        }).pipe(reportRefusal(options.mode), Effect.map(Option.some)),
        Effect.as(listener.stopped, Option.none()),
      );
      if (Option.isNone(configured))
        return yield* Effect.logInfo("Local server stopped before it was configured");
      const settings = configured.value;
      yield* listener.waiting(undefined);
      const configuredMs = uptimeMs();
      yield* Effect.logInfo("Local server configuration ready").pipe(
        Effect.annotateLogs({
          ...(options.mode === "stdio"
            ? {}
            : { "startup.registration_ms": registeredMs - lockedMs }),
          "startup.configuration_ms": configuredMs - registeredMs,
          "startup.elapsed_ms": configuredMs,
        }),
      );
      const web =
        process.env.EXECUTOR_DESKTOP_DEV === "1"
          ? yield* Effect.promise(() => import("./development.ts")).pipe(
              Effect.flatMap(({ developmentWeb }) =>
                developmentWeb(settings, { cacheDir: ".local/vite-desktop" }),
              ),
            )
          : undefined;
      const server = yield* composeLocalServer(
        listener,
        { ...settings, password },
        { product: "cli", web },
      ).pipe(reportRefusal(options.mode));
      yield* registeredReady;
      switch (options.mode) {
        case "foreground": {
          const link = yield* server.issuePairingLink;
          const origin = settings.browserOrigin ?? server.url;
          yield* Console.log(
            `Executor: ${origin}\nMCP: ${origin}/mcp\nConnect (one use, expires in 5 minutes):\n${Redacted.value(link.url)}`,
          );
          yield* Effect.forkScoped(updateNotice(directory, options.entry));
          break;
        }
        case "stdio":
          yield* Console.log(
            JSON.stringify({
              url: server.url,
              ...(settings.browserOrigin === undefined
                ? {}
                : { browserOrigin: settings.browserOrigin }),
            }),
          );
          break;
        case "service":
          break;
      }
      const reason = yield* options.mode === "stdio"
        ? Effect.raceFirst(listener.stopped, inputClosed)
        : listener.stopped;
      yield* Effect.logInfo("Local server stopping").pipe(Effect.annotateLogs({ reason }));
      if (options.mode === "stdio" && reason !== inputClosedReason)
        yield* Console.error(`Executor stopped: ${reason}.`);
    }).pipe(reportStartupFailure, Effect.provideContext(services));
  });

export const serveProcess = (options: ServeOptions) =>
  Effect.gen(function* () {
    const loadedMs = uptimeMs();
    const directory = yield* serviceDirectory;
    const settings = yield* readSettings(directory);
    const variable = Option.isSome(yield* Config.String("EXECUTOR_PORT").pipe(Config.option));
    const port = yield* listenPortConfig(settings.port).pipe(
      Effect.mapError(
        () =>
          new LocalConfigurationError({
            reason: "misconfigured",
            message:
              "EXECUTOR_PORT must be a port number from 0 to 65535, where 0 chooses any free port. Nothing was started.",
          }),
      ),
    );
    const password =
      options.mode === "stdio"
        ? yield* parentPassword
        : yield* Effect.sync(() =>
            Redacted.make(Base64Url.encode(globalThis.crypto.getRandomValues(new Uint8Array(32)))),
          );
    yield* Effect.sync(() => {
      delete process.env[servicePasswordVariable];
      if (options.mode !== "service") return;
      Object.assign(process.env, settings.env, { EXECUTOR_DATA_DIR: directory });
      process.stdout.on("error", () => {});
      process.stderr.on("error", () => {});
    });
    return yield* Effect.scoped(
      serve(options, loadedMs, directory, { port, variable }, password).pipe(withHelperGuard),
    ).pipe(
      Effect.provideServiceEffect(
        ConfigProvider.ConfigProvider,
        Effect.sync(() => ConfigProvider.fromEnv()),
      ),
      Effect.tap(() =>
        Effect.sync(() => {
          setTimeout(() => process.exit(), 1_000).unref();
        }),
      ),
    );
  });
