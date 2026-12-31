import {
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Redacted,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  LocalAddress,
  type LocalInstance,
  LocalKeys,
  type LocalOptions,
  LocalRequestFailed,
  LocalStartFailed,
  SignInLink,
  localDefaults,
} from "../contracts/local.ts";
import { listTools } from "./mcp.ts";
import { offlineEnvironment } from "../contracts/offline.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";

const clearedVariables = [
  "EXECUTOR_API_KEY",
  "EXECUTOR_ENCRYPTION_KEY",
  "EXECUTOR_HOST",
  "EXECUTOR_DESKTOP_DATA_DIR",
  "EXECUTOR_DESKTOP_DEV",
  "PORTLESS_URL",
  "PORT",
  "NODE_OPTIONS",
] as const;

const randomHex = (bytes: number) =>
  Effect.sync(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  );

export const startLocal = (options: LocalOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const http = yield* HttpClient.HttpClient;
    const outer = yield* Effect.scope;
    const logFile = options.logFile;
    const started = (reason: LocalStartFailed["reason"], detail: string) =>
      new LocalStartFailed({ reason, detail, logFile });

    yield* fs.makeDirectory(options.dataDirectory, { recursive: true, mode: 0o700 });
    yield* fs.makeDirectory(path.dirname(logFile), { recursive: true });
    const log = yield* fs.open(logFile, { flag: "a", mode: 0o600 }).pipe(Scope.provide(outer));
    const encoder = new TextEncoder();
    const append = (bytes: Uint8Array) => log.writeAll(bytes).pipe(Effect.ignore);
    const cleared = Object.fromEntries(clearedVariables.map((name) => [name, undefined]));

    const launch = (port: number) =>
      Effect.gen(function* () {
        const scope = yield* Scope.fork(outer, "sequential");
        const password = Redacted.make(yield* randomHex(32));
        const child = yield* spawner
          .spawn(
            ChildProcess.make(
              "node",
              [path.join(options.checkout, "apps/local/server/src/bin.ts"), "serve", "--stdio"],
              {
                cwd: options.checkout,
                extendEnv: true,
                env: {
                  ...cleared,
                  ...offlineEnvironment,
                  EXECUTOR_DATA_DIR: options.dataDirectory,
                  EXECUTOR_PORT: String(port),
                  EXECUTOR_KEY_STORAGE: "file",
                  EXECUTOR_SERVICE_PASSWORD: password,
                  ...(options.browserOrigin === undefined
                    ? {}
                    : { EXECUTOR_BROWSER_ORIGIN: options.browserOrigin }),
                  ...options.environment,
                },
                stdin: "pipe",
                stdout: "pipe",
                stderr: "pipe",
                killSignal: "SIGTERM",
                forceKillAfter: `${scaled(localDefaults.stopWithinSeconds)} seconds`,
              },
            ),
          )
          .pipe(
            Scope.provide(scope),
            Effect.mapError((error) => started("spawn-failed", error.message)),
          );

        const address = yield* Deferred.make<typeof LocalAddress.Type>();
        yield* child.stderr.pipe(Stream.runForEach(append), Effect.ignore, Effect.forkIn(scope));
        yield* child.stdout.pipe(
          Stream.decodeText,
          Stream.splitLines,
          Stream.runForEach((line) =>
            append(encoder.encode(`${line}\n`)).pipe(
              Effect.andThen(
                Schema.decodeUnknownEffect(Schema.fromJsonString(LocalAddress))(line).pipe(
                  Effect.flatMap((decoded) => Deferred.succeed(address, decoded)),
                  Effect.ignore,
                ),
              ),
            ),
          ),
          Effect.ignore,
          Effect.forkIn(scope),
        );

        const stop = Effect.gen(function* () {
          yield* Stream.empty.pipe(Stream.run(child.stdin), Effect.ignore);
          yield* child.exitCode.pipe(
            Effect.timeout(`${scaled(localDefaults.stopWithinSeconds)} seconds`),
            Effect.ignore,
          );
          yield* Scope.close(scope, Exit.void);
        });

        const readyWithin = options.readyWithinSeconds ?? localDefaults.readyWithinSeconds;
        const readyLimit = scaled(readyWithin);
        const bound = yield* Deferred.await(address).pipe(
          Effect.raceFirst(
            child.exitCode.pipe(
              Effect.matchEffect({
                onFailure: (error) => Effect.fail(started("exited", error.message)),
                onSuccess: (code) =>
                  Effect.fail(started("exited", `the server exited with code ${code}`)),
              }),
            ),
          ),
          Effect.timeoutOrElse({
            duration: `${readyLimit} seconds`,
            orElse: () =>
              Effect.fail(started("hung", `no address within ${scaledText(readyWithin)}`)),
          }),
          Effect.tapError(() => stop),
        );
        return { bound, stop, pid: child.pid, password };
      });

    const first = yield* launch(0);
    const password = yield* Ref.make(first.password);
    const running = yield* Ref.make<Option.Option<Effect.Effect<void>>>(Option.some(first.stop));
    const down = Ref.getAndSet(running, Option.none()).pipe(
      Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: (stop) => stop })),
    );
    yield* Scope.addFinalizer(outer, down);

    const apiKeyFile = path.join(options.dataDirectory, "keys.json");
    const apiKey = fs.readFileString(apiKeyFile).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(LocalKeys))),
      Effect.map((keys) => Redacted.make(keys.apiKey)),
      Effect.mapError(
        () =>
          new LocalRequestFailed({ operation: "read-key", detail: `cannot read ${apiKeyFile}` }),
      ),
    );
    const url = first.bound.url;
    const mcpUrl = `${url}/mcp`;
    const ready = apiKey.pipe(
      Effect.flatMap((key) => listTools(mcpUrl, key)),
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.mapError((error) => started("not-ready", error.message)),
      Effect.tapError(() => down),
    );
    const tools = yield* ready;
    const port = Number(new URL(url).port);
    const up = Effect.gen(function* () {
      yield* down;
      const again = yield* launch(port);
      yield* Ref.set(running, Option.some(again.stop));
      yield* Ref.set(password, again.password);
      if (again.bound.url !== url)
        return yield* started("exited", `restarted at ${again.bound.url}, not ${url}`);
      yield* ready;
    });

    const linkWith = (credential: typeof apiKey) =>
      Effect.gen(function* () {
        const key = yield* credential;
        const failed = (detail: string) =>
          new LocalRequestFailed({ operation: "sign-in-link", detail });
        const response = yield* http
          .execute(
            HttpClientRequest.post(`${url}/auth/pair`).pipe(HttpClientRequest.bearerToken(key)),
          )
          .pipe(
            Effect.timeout(`${scaled(localDefaults.requestWithinSeconds)} seconds`),
            Effect.mapError((error) => failed(error.message)),
          );
        if (response.status >= 300) return yield* failed(`HTTP ${response.status}`);
        const text = yield* response.text.pipe(Effect.mapError((error) => failed(error.message)));
        const link = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SignInLink))(
          text,
        ).pipe(Effect.mapError(() => failed("the server did not return a link")));
        return Redacted.make(link.url);
      });

    return {
      url,
      origin: first.bound.browserOrigin ?? url,
      mcpUrl,
      apiKeyFile,
      logFile,
      pid: first.pid,
      tools,
      apiKey,
      signInLink: linkWith(apiKey),
      personLink: linkWith(Ref.get(password)),
      stop: down,
      down,
      up,
    } satisfies LocalInstance;
  });
