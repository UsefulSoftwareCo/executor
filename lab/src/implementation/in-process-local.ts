import { mkdtemp, cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  composeLocalServer,
  listenLocal,
  localConfiguration,
  lockDataDirectory,
  makeLocalAuth,
  makeLocalMcpOAuth,
} from "@executor-js/local-server/node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Clock, ConfigProvider, Effect, Layer, Logger, Redacted, Ref, type Scope } from "effect";
import { Cookies, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { OtlpExporter } from "effect/observability";
import { ClockHang, requestHeader } from "../contracts/clock.ts";
import {
  McpCallFailed,
  type ClientOptions,
  type Host,
  type McpSession,
} from "../contracts/host.ts";
import { liveHang, trackedClient } from "./clients.ts";
import { makeControlledClock, type ControlledClock } from "./controlled-clock.ts";
import { denyEgressHttpClient, type EgressGuard } from "./egress.ts";
import { analyticsConfiguration, makeRecording, type Recording } from "./recording.ts";
import { freshConnectionFetch, freshConnectionHttpClient } from "./fresh-connections.ts";
import { makeNormaliser } from "./normalise.ts";
import { requireSession } from "./session.ts";
import { offlineEnvironment } from "../contracts/offline.ts";

export const localJobs = {
  "workflow-reconcile": "5 seconds",
  "repository-recovery": "10 seconds",
  "idle-agent-grant-expiry": "1 day",
} as const;
export type LocalJob = keyof typeof localJobs;

export interface LocalHostOptions {
  readonly registryUrl?: string;
  readonly browserOrigin?: string;
  readonly password?: Redacted.Redacted<string>;
  readonly opPath?: string;
  readonly record?: true;
}

const configuration = (directory: string, options: LocalHostOptions = {}) =>
  ConfigProvider.fromUnknown({
    ...offlineEnvironment,
    EXECUTOR_DATA_DIR: directory,
    EXECUTOR_KEY_STORAGE: "file",
    ...(options.browserOrigin === undefined
      ? {}
      : { EXECUTOR_BROWSER_ORIGIN: options.browserOrigin }),
    ...(options.registryUrl === undefined ? {} : { EXECUTOR_REGISTRY_URL: options.registryUrl }),
    ...(options.opPath === undefined ? {} : { EXECUTOR_OP_PATH: options.opPath }),
    ...(options.record === true ? analyticsConfiguration : {}),
  });

const platformServices = (egress: Pick<EgressGuard, "record">) =>
  Layer.mergeAll(
    NodeServices.layer,
    NodeHttpServer.layerHttpServices,
    NodeCrypto.layerSecureRandom,
    NodeCrypto.layerDigest,
    denyEgressHttpClient(egress),
    OtlpExporter.layerFlusher,
  );

const startServer = (directory: string, options: LocalHostOptions = {}) =>
  Effect.gen(function* () {
    const settings = yield* localConfiguration(process.platform);
    const { password } = options;
    const listener = yield* listenLocal({ port: 0, password });
    yield* lockDataDirectory(settings.directory, { port: listener.port });
    const server = yield* composeLocalServer(
      listener,
      { ...settings, ...(password === undefined ? {} : { password }) },
      { product: "cli" },
    );
    if (password !== undefined)
      yield* Effect.promise(() =>
        writeFile(
          join(settings.directory, "server.json"),
          JSON.stringify({
            id: listener.id,
            version: listener.version,
            url: server.url,
            pid: process.pid,
            password: Redacted.value(password),
          }),
          { mode: 0o600 },
        ),
      );
    return { settings, url: server.url, personLink: server.issuePairingLink };
  }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, configuration(directory, options)));

export const createLocalTemplate = (directory: string, egress: Pick<EgressGuard, "record">) =>
  Effect.scoped(startServer(directory)).pipe(
    Effect.andThen(
      Effect.promise(() => rm(join(directory, "diagnostics"), { recursive: true, force: true })),
    ),
    Effect.provide(platformServices(egress)),
    Effect.provide(Logger.layer([])),
  );

const mcpSession = (
  baseUrl: string,
  credential: Redacted.Redacted<string>,
  clock: ControlledClock,
): Effect.Effect<McpSession, McpCallFailed, Scope.Scope> =>
  Effect.gen(function* () {
    const fetchTracked: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.method === "GET") return freshConnectionFetch(request);
      const tracked = Effect.runSync(clock.track(`${request.method} /mcp`));
      const headers = new Headers(request.headers);
      headers.set(requestHeader, tracked.id);
      try {
        return await freshConnectionFetch(new Request(request, { headers }));
      } finally {
        Effect.runSync(tracked.done);
      }
    };
    const call = <A>(operation: string, run: () => Promise<A>) =>
      liveHang(
        Effect.tryPromise({
          try: run,
          catch: (error) =>
            new McpCallFailed({
              operation,
              message: error instanceof Error ? error.message : String(error),
            }),
        }),
        () => new ClockHang({ waitingFor: `MCP ${operation}`, detail: [] }),
      );
    const client = new Client({ name: "executor-lab", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${Redacted.value(credential)}` } },
      fetch: fetchTracked,
    });
    const connected: Omit<StreamableHTTPClientTransport, "sessionId"> = transport;
    yield* Effect.acquireRelease(
      call("initialize", () => client.connect(connected)),
      () => Effect.promise(() => client.close()),
    );
    return {
      listTools: call("tools/list", () => client.listTools()).pipe(
        Effect.map((result) =>
          result.tools.map(({ name, description }) => ({ name, description })),
        ),
      ),
      callTool: (name, input) =>
        call(`tools/call ${name}`, () => client.callTool({ name, arguments: input })),
    };
  });

const startLocalHost = (directory: string, options: LocalHostOptions) =>
  Effect.gen(function* () {
    const session = requireSession();
    const clock = yield* makeControlledClock(session.t0).pipe(Effect.orDie);
    const logs: Array<string> = [];
    const collect = Logger.make(({ message, logLevel }) => {
      logs.push(
        `${logLevel} ${Array.isArray(message) ? message.map(String).join(" ") : String(message)}`,
      );
    });
    const recording = makeRecording();
    if (options.record === true)
      yield* Effect.acquireRelease(Effect.sync(recording.record), (stop) => Effect.sync(stop));
    const started = startServer(directory, options);
    const { settings, url, personLink } = yield* (
      options.record === true ? Effect.withTracer(started, recording.tracer) : started
    ).pipe(
      Effect.provideService(Clock.Clock, clock.clock),
      Effect.provide(platformServices(session.egress)),
      Effect.provide(
        Logger.layer(options.record === true ? [collect, recording.logger] : [collect]),
      ),
      Effect.orDie,
    );
    yield* Effect.forEach(Object.values(localJobs), clock.sleeping, { discard: true }).pipe(
      Effect.orDie,
    );
    yield* Effect.addFinalizer(() =>
      clock.release.pipe(
        Effect.catchTag("ClockMisuse", (misuse) =>
          Effect.sync(() => {
            session.misuse.push(misuse.message);
          }),
        ),
      ),
    );
    const baseClient = (options: ClientOptions) =>
      Effect.gen(function* () {
        const fetchClient = yield* HttpClient.HttpClient.pipe(
          Effect.provide(freshConnectionHttpClient),
        );
        const cookies = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([]);
        const headers: Record<string, string> = {};
        if ((options.credential ?? "administrator") === "administrator")
          headers.authorization = `Bearer ${Redacted.value(settings.apiKey)}`;
        if (options.origin !== undefined) headers.origin = options.origin;
        const withHeaders = HttpClient.mapRequest(
          fetchClient,
          HttpClientRequest.setHeaders(headers),
        );
        const jarred =
          (options.cookies ?? "jar") === "jar"
            ? HttpClient.withCookiesRef(withHeaders, cookies)
            : withHeaders;
        return trackedClient(clock, jarred);
      });
    const host: Host<LocalJob> & {
      readonly logs: () => ReadonlyArray<string>;
      readonly dataDirectory: string;
      readonly savedText: Effect.Effect<string>;
      readonly personLink: Effect.Effect<string>;
      readonly recording: Recording;
    } = {
      logs: () => [...logs],
      dataDirectory: directory,
      savedText: Effect.promise(async () => {
        const entries = await readdir(directory, { recursive: true, withFileTypes: true });
        const files = entries.filter((entry) => entry.isFile());
        const texts = files.map((file) => readFile(join(file.parentPath, file.name), "latin1"));
        return (await Promise.all(texts)).join("\n");
      }),
      personLink: Effect.map(personLink, (link) => Redacted.value(link.url)),
      recording,
      product: "local",
      baseUrl: url,
      clock,
      normaliser: makeNormaliser({ t0: session.t0 }),
      administratorCredential: settings.apiKey,
      api: (api, options = {}) =>
        Effect.gen(function* () {
          const client = yield* baseClient(options);
          return yield* HttpApiClient.make(api, { baseUrl: url }).pipe(
            Effect.provideService(HttpClient.HttpClient, client),
          );
        }),
      http: (options = {}) =>
        baseClient(options).pipe(
          Effect.map(HttpClient.mapRequest(HttpClientRequest.prependUrl(url))),
        ),
      mcp: mcpSession(url, settings.apiKey, clock),
      background: {
        jobs: Object.keys(localJobs) as Array<LocalJob>,
        run: (job) => clock.advance(localJobs[job]),
      },
    };
    return host;
  });

type ConnectionCreation = Parameters<
  Effect.Success<ReturnType<typeof makeLocalMcpOAuth>>["connections"]["create"]
>[0];

export const localInstallation = Effect.gen(function* () {
  const session = requireSession();
  const directory = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const created = await mkdtemp(join(dirname(session.templateDirectory), "installation-"));
      await cp(session.templateDirectory, created, { recursive: true });
      return created;
    }),
    (created) => Effect.promise(() => rm(created, { recursive: true, force: true })),
  );
  const start = (options: LocalHostOptions = {}) => startLocalHost(directory, options);
  const saveBrowserConnection = (input: Omit<ConnectionCreation, "approval">) =>
    Effect.scoped(
      Effect.gen(function* () {
        const settings = yield* localConfiguration(process.platform);
        const auth = yield* makeLocalAuth(
          globalThis.crypto,
          settings.directory,
          settings.encryptionKey,
        );
        const oauth = yield* makeLocalMcpOAuth(settings, auth, globalThis.crypto);
        yield* oauth.connections.create({ ...input, approval: "browser" });
      }),
    ).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, configuration(directory)),
      Effect.provide(platformServices(session.egress)),
      Effect.provide(Logger.layer([])),
      Effect.orDie,
    );
  return Object.assign(start, { saveBrowserConnection });
});

export const localHostWith = (options: LocalHostOptions) =>
  Effect.flatMap(localInstallation, (start) => start(options));

export const localHost = localHostWith({});
