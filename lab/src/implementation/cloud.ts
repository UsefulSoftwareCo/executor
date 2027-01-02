import { publishDirectory } from "./published-directory.ts";
import { randomBytes } from "node:crypto";
import { cp, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Redacted,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect";
import { HttpClient } from "effect/http";
import { freshConnectionHttpClient } from "./fresh-connections.ts";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { CredentialRequest } from "@executor-js/emulate";
import {
  CloudStartFailed,
  cloudDefaults,
  cloudStandIns,
  type CloudInstance,
  type CloudOptions,
  type CloudStandInName,
} from "../contracts/cloud.ts";
import { packAppsFramework } from "../../../apps/hosted/cloud/src/infrastructure/apps-framework.ts";
import { appsVersionBinding } from "../../../apps/hosted/cloud/src/infrastructure/deploy-bundles.ts";
import { forwarder } from "./forwarder.ts";
import { sharedOfflineEnvironment } from "../contracts/offline.ts";
import { createCluster, postgresLogBeside, startPostgres } from "./postgres.ts";
import { mailbox, standIn, type StandIn } from "./stand-ins.ts";
import { scaled } from "../contracts/time-scale.ts";
import { runtimeStorageNeeds } from "../contracts/memory-storage.ts";
import {
  describeMemoryStorage,
  inspectMemoryRoot,
  linuxMemoryRoot,
  storageInMemory,
  storagePlace,
} from "./memory-storage.ts";
import { holdSharedDatabases } from "./shared-databases.ts";
import { startErrors } from "./start-errors.ts";

const stackPath = ["apps", "hosted", "cloud"] as const;
const frameworkBuild = ["scripts", "build-framework.ts"] as const;
const generatedEntry = ".generated";
const localArtifactsArchive = fileURLToPath(
  new URL("../../vendor/miniflare-artifacts-5.20261123.1-beta.tgz", import.meta.url),
);

export const localArtifactsArguments = (input: {
  readonly checkout: string;
  readonly directory: string;
}) => ["-xzf", localArtifactsArchive, "-C", input.directory] as const;
const privateEntries = new Set([".alchemy"]);
const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");

const announced = /\[([A-Za-z]+)\] ready at (http:\/\/\S+)/u;
const started = /\[([A-Za-z]+)\] Started in \d+ms → (http:\/\/[^\s/]+)/u;
const planned = /Done: \d+ succeeded/u;
const planFailed = /alchemy dev: (?:run|apply) failed|Failed: \d+ succeeded, \d+ failed/u;

// external: alchemy keeps workerd's storage in .alchemy/local (localStorageDirectory in its LocalRuntime).
const runtimeStorageEntry = "local";

const inheritedPath = (checkout: string) =>
  [
    join(checkout, "apps/hosted/cloud/node_modules/.bin"),
    join(checkout, "node_modules/.bin"),
    ...(process.env.PATH ?? "").split(":"),
  ].join(":");

export const sourceView = (checkout: string, tree: string) =>
  Effect.promise(async () => {
    let source = checkout;
    let target = tree;
    for (const depth of [...stackPath, undefined]) {
      await mkdir(target, { recursive: true });
      for (const entry of await readdir(source)) {
        if (entry === depth || (depth === undefined && privateEntries.has(entry))) continue;
        await symlink(join(source, entry), join(target, entry));
      }
      if (depth === undefined) break;
      source = join(source, depth);
      target = join(target, depth);
    }
    return target;
  });

const secret = () => randomBytes(32).toString("hex");

const Secrets = Schema.Struct({ betterAuthSecret: Schema.String, encryptionKey: Schema.String });

const instanceSecrets = (options: CloudOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = join(options.directory, "secrets.json");
    if (options.persistent === true && (yield* fs.exists(file)))
      return yield* fs
        .readFileString(file)
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Secrets))));
    const created = { betterAuthSecret: secret(), encryptionKey: secret() };
    if (options.persistent === true)
      yield* fs.writeFileString(file, JSON.stringify(created), { mode: 0o600 });
    return created;
  });

export const cloudStandInConfiguration = (
  standIns: Readonly<Record<CloudStandInName, StandIn>>,
  origin: string,
) =>
  Effect.gen(function* () {
    const mint = (name: CloudStandInName, request: CredentialRequest) =>
      Effect.tryPromise({
        try: () => standIns[name].client.credentials.mint(request),
        catch: (cause) => new Error(`the ${name} stand-in refused a credential: ${String(cause)}`),
      });
    const oauth = (name: "google" | "github") =>
      mint(name, {
        type: "oauth-authorization-code",
        redirect_uris: [`${origin}/api/auth/callback/${name}`],
      });
    const token = (name: CloudStandInName) =>
      mint(name, {}).pipe(
        Effect.flatMap((issued) =>
          issued.token === undefined
            ? Effect.fail(new Error(`the ${name} stand-in issued no token`))
            : Effect.succeed(issued.token),
        ),
      );
    const autumnKey = `am_sk_test_${randomBytes(16).toString("hex")}`;
    yield* Effect.tryPromise({
      try: () => standIns.autumn.client.seed({ tokens: { [autumnKey]: { login: "admin" } } }),
      catch: (cause) => new Error(`the autumn stand-in refused a seeded key: ${String(cause)}`),
    });
    const http = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
    const discovery = yield* http
      .get(`${standIns.google.url}/.well-known/openid-configuration`)
      .pipe(
        Effect.flatMap((response) => response.json),
        Effect.mapError((error) => new Error(error.message)),
      );
    const google = yield* oauth("google");
    const github = yield* oauth("github");
    return {
      google: {
        baseUrl: standIns.google.url,
        clientId: google.client_id,
        clientSecret: google.client_secret,
        discovery,
      },
      github: {
        baseUrl: standIns.github.url,
        clientId: github.client_id,
        clientSecret: github.client_secret,
      },
      mail: { baseUrl: standIns.resend.url, token: yield* token("resend") },
      company: { baseUrl: standIns.context.url, token: yield* token("context") },
      billing: { baseUrl: standIns.autumn.url, token: autumnKey },
      workos: { baseUrl: standIns.workos.url, token: yield* token("workos") },
    };
  });

export const startCloud = (options: CloudOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const outer = yield* Effect.scope;
    const scope = yield* Scope.fork(outer, "sequential");
    const logFile = options.logFile;
    const fail = (reason: CloudStartFailed["reason"]) => (cause: unknown) =>
      new CloudStartFailed({
        reason,
        detail: cause instanceof Error ? cause.message : String(cause),
        logFile,
      });
    const begin = yield* Clock.currentTimeMillis;
    const since = Effect.map(Clock.currentTimeMillis, (now) => now - begin);

    const discardedAtStop = options.keepDirectory !== true && options.persistent !== true;
    yield* Scope.addFinalizer(
      scope,
      discardedAtStop
        ? Effect.promise(() => rm(options.directory, { recursive: true, force: true }))
        : Effect.void,
    );
    const home = join(options.directory, "home");
    const temporary = join(options.directory, "tmp");
    const pgdata = join(options.directory, "postgres");
    const dotAlchemy = join(options.directory, "alchemy");
    const tree = join(options.directory, "tree");
    yield* Effect.tryPromise({
      try: async () => {
        await rm(tree, { recursive: true, force: true });
        await mkdir(options.directory, { recursive: true, mode: 0o700 });
        await Promise.all([
          mkdir(home, { recursive: true }),
          mkdir(temporary, { recursive: true }),
          mkdir(join(options.checkout, ...stackPath, generatedEntry), { recursive: true }),
        ]);
      },
      catch: fail("prepare"),
    });
    const framework = yield* Effect.scoped(
      Effect.gen(function* () {
        const build = yield* spawner.spawn(
          ChildProcess.make("node", [join(options.checkout, ...stackPath, ...frameworkBuild)], {
            cwd: join(options.checkout, ...stackPath),
            env: {
              PATH: inheritedPath(options.checkout),
              HOME: home,
              TMPDIR: temporary,
              TZ: "UTC",
              LANG: "C.UTF-8",
              NO_COLOR: "1",
            },
            extendEnv: false,
            stdin: "ignore",
          }),
        );
        const [output, exitCode] = yield* Effect.all(
          [build.all.pipe(Stream.decodeText(), Stream.mkString), build.exitCode],
          { concurrency: "unbounded" },
        );
        if (Number(exitCode) !== 0)
          return yield* Effect.fail(
            `${frameworkBuild.join("/")} exited with code ${exitCode}:\n${output.trimEnd()}`,
          );
      }),
    ).pipe(Effect.mapError(fail("prepare")), Effect.forkIn(scope));
    const stack = yield* sourceView(options.checkout, tree);
    const existing = yield* fs.exists(pgdata).pipe(Effect.mapError(fail("prepare")));
    yield* Effect.tryPromise({
      try: async () => {
        if (options.template !== undefined && !existing) {
          await cp(join(options.template, "alchemy"), dotAlchemy, { recursive: true });
          await cp(join(options.template, "postgres"), pgdata, { recursive: true });
        } else await mkdir(dotAlchemy, { recursive: true });
        await symlink(dotAlchemy, join(stack, ".alchemy"));
        await writeFile(
          join(dotAlchemy, "version-check.json"),
          JSON.stringify({ checkedAt: Date.now(), distTags: {} }),
        );
      },
      catch: fail("prepare"),
    });
    const inMemory =
      discardedAtStop && storagePlace(process.platform) === "memory"
        ? yield* storageInMemory({
            product: "Cloud",
            root: linuxMemoryRoot,
            needMb: runtimeStorageNeeds.cloudMb,
            inspect: inspectMemoryRoot,
            storage: join(dotAlchemy, runtimeStorageEntry),
            prefix: "executor-lab-cloud-storage-",
          }).pipe(Scope.provide(scope), Effect.mapError(fail("prepare")))
        : undefined;
    yield* fs
      .makeDirectory(join(logFile, ".."), { recursive: true })
      .pipe(Effect.mapError(fail("prepare")));
    const log = yield* fs
      .open(logFile, { flag: "a", mode: 0o600 })
      .pipe(Scope.provide(scope), Effect.mapError(fail("prepare")));
    const encoder = new TextEncoder();
    if (inMemory !== undefined)
      yield* log
        .writeAll(encoder.encode(`${yield* describeMemoryStorage(inMemory)}\n`))
        .pipe(Effect.ignore);

    const origin = yield* forwarder({ listen: "loopback-both" }).pipe(
      Scope.provide(scope),
      Effect.mapError(fail("prepare")),
    );
    const appUi = yield* forwarder({ listen: "loopback-both" }).pipe(
      Scope.provide(scope),
      Effect.mapError(fail("prepare")),
    );
    const url = `http://localhost:${origin.port}`;
    const appUiUrl = `http://localhost:${appUi.port}`;

    const running = yield* Effect.forEach(cloudStandIns, (name) =>
      standIn(name).pipe(Effect.map((instance) => [name, instance] as const)),
    ).pipe(Scope.provide(scope), Effect.mapError(fail("stand-ins")));
    const standIns = Object.fromEntries(running) as Record<CloudStandInName, StandIn>;
    const emulators = yield* cloudStandInConfiguration(standIns, url).pipe(
      Effect.mapError(fail("stand-ins")),
    );
    const standInsMs = yield* since;

    if (!(yield* fs.exists(pgdata).pipe(Effect.mapError(fail("postgres")))))
      yield* createCluster(pgdata, Redacted.make(secret())).pipe(Effect.mapError(fail("postgres")));
    const secrets = yield* instanceSecrets(options).pipe(Effect.mapError(fail("prepare")));
    const postgres = yield* startPostgres(pgdata, postgresLogBeside(logFile)).pipe(
      Scope.provide(scope),
      Effect.mapError(fail("postgres")),
    );
    const postgresMs = (yield* since) - standInsMs;

    const localArtifacts = join(options.directory, "local-artifacts");
    const unpacked = yield* Effect.scoped(
      Effect.gen(function* () {
        yield* fs.makeDirectory(localArtifacts, { recursive: true });
        const tar = yield* spawner.spawn(
          ChildProcess.make(
            "tar",
            localArtifactsArguments({ checkout: options.checkout, directory: localArtifacts }),
            { stdin: "ignore", stdout: "ignore", stderr: "pipe" },
          ),
        );
        return yield* tar.exitCode;
      }),
    ).pipe(Effect.mapError(fail("prepare")));
    if (Number(unpacked) !== 0)
      return yield* fail("prepare")(`tar could not unpack ${localArtifactsArchive}`);

    const appsFramework = join(options.directory, "apps-framework");
    const packed = yield* packAppsFramework(options.checkout, appsFramework).pipe(
      Effect.mapError(fail("prepare")),
    );
    const preparedMs = yield* since;
    const environment: Record<string, string> = {
      PATH: inheritedPath(options.checkout),
      HOME: home,
      TMPDIR: temporary,
      TZ: "UTC",
      LANG: "C.UTF-8",
      CI: "true",
      NO_COLOR: "1",
      ...sharedOfflineEnvironment,
      ALCHEMY_HOME: join(options.directory, "alchemy-home"),
      NODE_ENV: "development",
      CLOUDFLARE_ACCOUNT_ID: "00000000000000000000000000000000",
      BETTER_AUTH_URL: url,
      BETTER_AUTH_SECRET: secrets.betterAuthSecret,
      EXECUTOR_ENCRYPTION_KEY: secrets.encryptionKey,
      CLOUD_DEV_API_PORT: "0",
      CLOUD_DEV_DASHBOARD: options.dashboard ?? "built",
      CLOUD_DEV_DATABASE_PORT: String(postgres.port),
      CLOUD_DEV_DATABASE_PASSWORD: Redacted.value(postgres.password),
      CLOUD_DEV_EXTERNAL_DATABASE: "true",
      CLOUD_DEV_APP_UI_PORT: "0",
      CLOUD_DEV_SITE_ORIGIN: cloudDefaults.siteOrigin,
      EXECUTOR_PUBLISHED_RELEASE: cloudDefaults.publishedRelease,
      EXECUTOR_APP_UI_BASE_URL: appUiUrl,
      EXECUTOR_EMULATORS: JSON.stringify(emulators),
      ALCHEMY_LOCAL_ARTIFACTS: join(localArtifacts, "miniflare-artifacts"),
      EXECUTOR_APPS_FRAMEWORK: appsFramework,
      [appsVersionBinding]: packed.version,
      ...options.environment,
    };
    yield* Fiber.join(framework);
    const holding = yield* Scope.fork(scope);
    yield* holdSharedDatabases({
      storage: join(dotAlchemy, runtimeStorageEntry),
      home: join(options.directory, "shared-databases"),
    }).pipe(Scope.provide(holding), Effect.mapError(fail("prepare")));
    const child = yield* spawner
      .spawn(
        ChildProcess.make("alchemy", ["dev", "--stage", cloudDefaults.stage], {
          cwd: stack,
          env: environment,
          extendEnv: false,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          killSignal: "SIGINT",
          forceKillAfter: `${scaled(cloudDefaults.stopWithinSeconds)} seconds`,
        }),
      )
      .pipe(Scope.provide(scope), Effect.mapError(fail("spawn")));

    const workers = yield* Ref.make<Record<string, string>>({});
    const source = options.dashboard === "source";
    const webStarted = yield* Ref.make(false);
    const webName = "DevelopmentWeb";
    const pending = yield* Ref.make<ReadonlySet<string>>(new Set(source ? [webName] : []));
    const WebAddress = Schema.fromJsonString(Schema.Struct({ url: Schema.String }));
    const startWeb = (api: string) =>
      Effect.gen(function* () {
        const web = yield* spawner.spawn(
          ChildProcess.make(
            "node",
            [join(options.checkout, "apps/hosted/cloud/scripts/development-web.ts")],
            {
              cwd: join(options.checkout, "apps/hosted/cloud"),
              env: {
                ...environment,
                HOSTED_API_URL: api,
                CLOUD_DEV_WEB_PORT: "0",
                ...(options.signInFile === undefined
                  ? {}
                  : { CLOUD_DEV_SIGN_IN_FILE: options.signInFile }),
              },
              extendEnv: false,
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
              killSignal: "SIGINT",
              forceKillAfter: "10 seconds",
            },
          ),
        );
        const announce = (raw: string) =>
          Effect.gen(function* () {
            yield* log.writeAll(encoder.encode(`[${webName}] ${raw}\n`)).pipe(Effect.ignore);
            if (options.onLine !== undefined) yield* options.onLine(`[${webName}] ${raw}`);
            const bound = Schema.decodeUnknownOption(WebAddress)(raw);
            if (bound._tag === "None") return;
            yield* origin.target({
              host: "127.0.0.1",
              port: Number(new URL(bound.value.url).port),
            });
            yield* Ref.update(workers, (all) => ({ ...all, [webName]: bound.value.url }));
            yield* Ref.update(
              pending,
              (set) => new Set([...set].filter((entry) => entry !== webName)),
            );
            yield* settle;
          });
        for (const stream of [web.stdout, web.stderr])
          yield* stream.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runForEach(announce),
            Effect.ignore,
            Effect.forkIn(scope),
          );
      }).pipe(Scope.provide(scope), Effect.ignore);
    const planDone = yield* Ref.make(false);
    const failedLine = yield* Ref.make<string | undefined>(undefined);
    const plannedAt = yield* Ref.make(0);
    const ready = yield* Deferred.make<void, CloudStartFailed>();
    const settle = Effect.gen(function* () {
      if ((yield* Ref.get(planDone)) && (yield* Ref.get(pending)).size === 0)
        yield* Deferred.succeed(ready, undefined);
    });
    const onLine = (readError: ReturnType<typeof startErrors>) => (raw: string) =>
      Effect.gen(function* () {
        const line = raw.replace(ansi, "");
        yield* log.writeAll(encoder.encode(`${line}\n`)).pipe(Effect.ignore);
        if (options.onLine !== undefined) yield* options.onLine(line);
        const announce = announced.exec(line);
        if (announce !== null) {
          const name = announce[1]!;
          if ((yield* Ref.get(workers))[name] === undefined)
            yield* Ref.update(pending, (set) => new Set([...set, name]));
        }
        const up = started.exec(line);
        if (up !== null) {
          const name = up[1]!;
          const address = up[2]!;
          yield* Ref.update(workers, (all) => ({ ...all, [name]: address }));
          yield* Ref.update(pending, (set) => new Set([...set].filter((entry) => entry !== name)));
          const port = Number(new URL(address).port);
          if (name === "Api" && !source) yield* origin.target({ host: "127.0.0.1", port });
          if (name === "Api" && source && !(yield* Ref.getAndSet(webStarted, true)))
            yield* startWeb(address);
          if (name === "AppPages") yield* appUi.target({ host: "127.0.0.1", port });
        }
        if (planned.test(line)) {
          yield* Ref.set(planDone, true);
          yield* Ref.set(plannedAt, yield* since);
        }
        if (planFailed.test(line) && (yield* Ref.getAndSet(failedLine, line)) === undefined)
          yield* child.kill({ killSignal: "SIGINT" }).pipe(Effect.ignore, Effect.forkIn(scope));
        yield* readError(line);
        yield* settle;
      });
    const consume = (stream: typeof child.stdout) =>
      stream.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach(
          onLine(
            startErrors({
              scope,
              isUp: (part) => Effect.map(Ref.get(workers), (all) => all[part] !== undefined),
              report: (detail) => Deferred.fail(ready, fail("part-failed")(detail)),
            }),
          ),
        ),
        Effect.ignore,
        Effect.forkIn(scope),
      );
    const output = [yield* consume(child.stdout), yield* consume(child.stderr)];

    const stop = Scope.close(scope, Exit.void);
    yield* Scope.addFinalizer(outer, stop);

    const readyWithin = scaled(options.readyWithinSeconds ?? cloudDefaults.readyWithinSeconds);
    yield* Deferred.await(ready).pipe(
      Effect.raceFirst(
        child.exitCode.pipe(
          Effect.matchEffect({
            onFailure: (error) => Effect.fail(fail("exited")(error)),
            onSuccess: (code) =>
              Effect.gen(function* () {
                yield* Fiber.joinAll(output).pipe(Effect.timeoutOption("10 seconds"));
                const line = yield* Ref.get(failedLine);
                return yield* line === undefined
                  ? Effect.fail(fail("exited")(`alchemy dev exited with code ${code}`))
                  : Effect.fail(
                      new CloudStartFailed({
                        reason: "plan-failed",
                        detail: `alchemy dev reported a failure (${line.trim()}); its whole output, with the error it printed, is in the log`,
                        logFile,
                      }),
                    );
              }),
          }),
        ),
      ),
      Effect.timeoutOrElse({
        duration: `${readyWithin} seconds`,
        orElse: () =>
          Effect.gen(function* () {
            const waiting = [...(yield* Ref.get(pending))].join(", ");
            return yield* fail("hung")(
              `not ready within ${readyWithin} seconds; still starting: ${waiting || "the plan"}`,
            );
          }),
      }),
      Effect.tapError(() => stop),
    );
    yield* Scope.close(holding, Exit.void);

    const addresses = yield* Ref.get(workers);
    return {
      url,
      apiUrl: addresses.Api ?? "",
      appUiUrl,
      databaseUrl: postgres.url,
      workers: addresses,
      standIns,
      mail: mailbox(standIns.resend),
      directory: options.directory,
      logFile,
      pid: child.pid,
      timings: {
        standInsMs,
        postgresMs,
        preparedMs,
        plannedMs: yield* Ref.get(plannedAt),
        readyMs: yield* since,
      },
      stop,
    } satisfies CloudInstance;
  });

export const cloudTemplateName = "cloud-template-v2";

export const createCloudTemplate = (options: {
  readonly checkout: string;
  readonly template: string;
  readonly logFile: string;
}) =>
  publishDirectory(options.template, (directory) =>
    Effect.gen(function* () {
      const instance = join(directory, "instance");
      yield* Effect.scoped(
        startCloud({
          checkout: options.checkout,
          directory: instance,
          logFile: options.logFile,
          keepDirectory: true,
        }),
      );
      yield* Effect.promise(async () => {
        await cp(join(instance, "alchemy"), join(directory, "alchemy"), { recursive: true });
        await rm(join(directory, "alchemy", "log"), { recursive: true, force: true });
        await cp(join(instance, "postgres"), join(directory, "postgres"), { recursive: true });
        await rm(instance, { recursive: true, force: true });
      });
    }),
  );
