/**
 * The runtime wrapper: turns an app's `app` Layer into what the
 * host loads (contract `AppObject` and `AppEntrypoint`).
 *
 * Inside the object, which the host runs as a facet with its own SQLite:
 *
 * - The app's Layer is built once into a context, with Effect's own services
 *   beneath it: `SqlClient` over the object's SQLite, `HttpRouter`, a single
 *   process cluster (`SingleRunner`'s parts, runner state in SQL) with
 *   `ClusterWorkflowEngine.layer`, `KeyValueStore` in a table, `FileSystem`,
 *   `Config`, `Tracer` and `Logger` over the host's capabilities, and Effect's
 *   fetch `HttpClient`.
 * - `fetch` goes into the app's `HttpRouter`, streaming both ways.
 * - Background work: the app tells the host when it next wants `wake()`
 *   (facets cannot set alarms). That time is the earliest unprocessed cluster
 *   message with a `deliver_at`, and at most 30 s away while a workflow body
 *   runs, so an abort mid-run is picked up. Every `DurableClock.sleep` is
 *   stored (`InMemoryThreshold` 0) because an in-memory timer dies with the
 *   object.
 * - The host, not the app, decides when to let the app go: it asks `status()`
 *   after each call and aborts the facet when nothing is in flight. Nothing
 *   here survives that abort, and nothing needs to: a new copy re-reads the
 *   database, and re-acquires the runner's own shard locks without waiting.
 *
 * The bundle's default entrypoint answers `describe()` without a database: it
 * builds the app's Layer against stand-in services that record what the app
 * registers (scheduled jobs, workflows) and refuse any I/O.
 */
import { forget } from "./internal/secrets.ts";
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as SqliteMigrator from "@effect/sql-sqlite-do/SqliteMigrator";
import {
  Cause,
  ConfigProvider,
  Context,
  Cron,
  DateTime,
  Duration,
  Effect,
  ErrorReporter,
  Exit,
  Layer,
  Option,
  Scope,
  Tracer,
} from "effect";
import * as Digest from "effect/crypto/Digest";
import * as CatalogStore from "./internal/catalog-store.ts";
import * as Defects from "./internal/defects.ts";
import * as PublicRoutes from "./internal/public-routes.ts";
import {
  ClusterCron,
  ClusterWorkflowEngine,
  Entity,
  MessageStorage,
  RunnerHealth,
  Runners,
  RunnerStorage,
  Sharding,
  ShardingConfig,
  SqlMessageStorage,
  SqlRunnerStorage,
} from "effect/cluster";
import { FetchHttpClient, HttpEffect, HttpRouter } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { Migrator, SqlClient } from "effect/sql";
import { DurableClock, WorkflowEngine } from "effect/workflow";
import * as Access from "./Access.ts";
import * as McpServer from "./McpServer.ts";
import * as Session from "./Session.ts";
import * as Http from "./Http.ts";
import * as Accounts from "./Accounts.ts";
import * as Events from "./internal/events.ts";
import * as Settings from "./Settings.ts";
import {
  type AccountEvent,
  type AccountEventResult,
  type AccountProfile,
  type AccountCredential,
  type AccountRef,
  type HostCall,
  type AppDescription,
  type AppEntrypoint,
  type AppEnv,
  type AppObject,
  type AppStatus,
  type CheckResult,
  type ParkedRuns,
  CONTRACT_VERSION,
  EVENT_RETENTION_MS,
  EVENTS_PER_ANSWER,
  type EmittedEvent,
  type McpDescription,
  type MigrateResult,
  type QueryRequest,
  type QueryResult,
  type Result,
  type RunControlResult,
  type RunRef,
  type ScheduledJobDescription,
  type Settled,
  CALL_HEADER,
  IDENTITY_HEADER,
  START_FAILURE_HEADER,
  type StartFailure,
  type StartFailureBody,
  type TelemetryBatch,
} from "./contract.ts";
import * as Files from "./internal/files.ts";
import { Host, HostInvocation } from "./internal/host.ts";
import { readOnlyQuery } from "./internal/query.ts";
import { makeRecorder } from "./internal/records.ts";
import { RunMember } from "./internal/member.ts";
import * as Retention from "./internal/retention.ts";
import * as Retries from "./internal/retries.ts";
import { makeTelemetry } from "./internal/telemetry.ts";

/** A statement that writes: `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, or one of those after `WITH`. */
const hostCall = <A, E, R>(invocation: string | undefined, effect: Effect.Effect<A, E, R>) =>
  invocation === undefined ? effect : Effect.provideService(effect, HostInvocation, invocation);

const authorWrite =
  /^\s*(insert|update|delete|replace|with\b[\s\S]*\b(insert|update|delete|replace))\b/iu;

/**
 * An app's `app` export: any Layer. A Layer's output is contravariant and its
 * error and requirements covariant, so every app's Layer is one of these; what
 * it requires is what this runtime provides.
 */
export type AppLayer = Layer.Layer<never, unknown, unknown>;

const appExportMissing = (module: Readonly<Record<string, unknown>>): Error => {
  const message =
    "app" in module
      ? "index.ts exports `app`, but it is not a Layer. Export the app's Layer by that name: `export const app = Layer.mergeAll(...)`."
      : "default" in module
        ? "index.ts has a default export and no `app`. A new-format app exports its Layer by name: replace `export default` with `export const app =`."
        : "index.ts exports no `app`. A new-format app exports its Layer by name: `export const app = Layer.mergeAll(...)`.";
  const error = new Error(message);
  error.name = "AppExportMissing";
  error.stack = `${error.name}: ${message}`;
  return error;
};

/**
 * The app's Layer, from its `index.ts`: the export named `app`, and nothing else. A module without
 * one gets a Layer that fails to start, naming what to write.
 */
export const appFrom = (module: Readonly<Record<string, unknown>>): AppLayer =>
  Layer.isLayer(module["app"])
    ? (module["app"] as AppLayer)
    : Layer.effectDiscard(Effect.fail(appExportMissing(module)));

interface JsonRpcReply {
  readonly result?: {
    readonly serverInfo?: { readonly name: unknown; readonly version: unknown };
    readonly _meta?: {
      readonly "io.modelcontextprotocol/serverInfo"?: {
        readonly name: unknown;
        readonly version: unknown;
      };
    };
    readonly instructions?: unknown;
  };
}

/** What the build step passes alongside the app's Layer. */
export interface AppBuild {
  /** `migrations/`, keyed `<id>_<name>` as Effect's `Migrator.fromRecord` expects. */
  readonly migrations: Readonly<Record<string, Effect.Effect<void, unknown, SqlClient.SqlClient>>>;
  readonly appsVersion: string;
  readonly effectVersion: string;
  /** Where the app's MCP server is mounted, by convention. */
  readonly mcpPath?: string | undefined;
}

/** Tunables; the defaults are the measured ones. */
export interface RuntimeOptions {
  /** While a workflow body runs, be woken at least this often. */
  readonly resumeBoundMs?: number | undefined;
  /** `SingleRunner`'s runner storage. Default `"sql"`. For experiments. */
  readonly runnerStorage?: "sql" | "memory" | undefined;
  /** How long ended runs are kept; the defaults are in `internal/retention.ts`. For experiments. */
  readonly retention?: Partial<Retention.Periods> | undefined;
  /** Count a job without a stored next run as in flight. Default true. For experiments. */
  readonly jobGuard?: boolean | undefined;
}

const MIGRATIONS_TABLE = "apps_migrations";
/** Fixed for good: every stored cluster message carries the shard it was hashed to. */
const SHARDS_PER_GROUP = 1;
/** How long `cleanup()` keeps pruning before it answers. */
const CLEANUP_MS = 5_000;

/** A write to the job tables this recent may be about to be acted on. */
const START_FAILURE_KEY = "apps-start-failure";
const SET_WAKE_RETRY_MS = 1_000;

/**
 * `AppStatus.isolate`: made once per isolate, on first use (a Worker may not make random values
 * while its module loads), and kept in this module's own variable for the isolate's life.
 */
// oxlint-disable-next-line executor/no-module-level-mutable-state -- it names the isolate, so it must outlive every request the isolate handles
let isolate: string | undefined;
const isolateId = (): string => (isolate ??= crypto.randomUUID());

/**
 * An error's message with every cause's under it: Effect's `Migrator` reports "Failed to execute
 * statement" and keeps SQLite's own reason ("no such table: …") a few causes down.
 */
const causeChain = (error: unknown): string => {
  const messages: Array<string> = [];
  let current: unknown = error;
  for (let depth = 0; current !== undefined && current !== null && depth < 8; depth += 1) {
    const message =
      typeof current === "object" && "message" in current
        ? String(current.message)
        : String(current);
    if (message !== "" && !messages.some((seen) => seen.includes(message))) messages.push(message);
    current =
      typeof current === "object"
        ? ((current as { readonly cause?: unknown; readonly reason?: unknown }).cause ??
          (current as { readonly reason?: unknown }).reason)
        : undefined;
  }
  return messages.join(": ");
};
const QUIET_MS = 100;
const OPEN_CALL_RECHECK_MS = 1_000;
const WAKE_SETTLE_MS = 2_000;
const WAKE_DRAIN_MS = 10_000;

interface Resident {
  readonly context: Context.Context<never>;
  readonly scope: Scope.Closeable;
  readonly handler: (request: Request, context?: Context.Context<never>) => Promise<Response>;
  readonly builtAt: number;
}

/** Thrown inside the object when the app's Layer could not be built; carries the failure. */
class StartFailed extends Error {
  constructor(readonly failure: StartFailure) {
    super(failure.message);
  }
}

/** The setting names a config failure points at (a `Config.String("X")` with no value points at `X`). */
const configPaths = (issue: unknown, out: Set<string>) => {
  if (typeof issue !== "object" || issue === null) return;
  const node = issue as {
    _tag?: string;
    path?: ReadonlyArray<unknown>;
    issue?: unknown;
    issues?: ReadonlyArray<unknown>;
  };
  if (node._tag === "Pointer" && Array.isArray(node.path) && node.path.length > 0)
    out.add(node.path.map(String).join("_"));
  configPaths(node.issue, out);
  for (const inner of node.issues ?? []) configPaths(inner, out);
};

/**
 * Why a Layer build failed, for the host. A `ConfigError` names settings: missing
 * when the app's settings have no such key, invalid when they do.
 */
/** The longest a hook runs: the host stops waiting at 30 seconds, so the hook stops there too. */
const HOOK_LIMIT = Duration.seconds(30);

const classify = (
  cause: Cause.Cause<unknown>,
  settings: Readonly<Record<string, string>> | undefined,
  missingDeclared: ReadonlyArray<string> = [],
): StartFailure => {
  const names = new Set<string>(missingDeclared);
  let config = false;
  for (const reason of cause.reasons) {
    const value =
      reason._tag === "Fail" ? reason.error : reason._tag === "Die" ? reason.defect : undefined;
    if (
      typeof value === "object" &&
      value !== null &&
      (value as { _tag?: string })._tag === "ConfigError"
    ) {
      config = true;
      configPaths((value as { cause?: { issue?: unknown } }).cause?.issue, names);
    }
  }
  const message = Cause.pretty(cause);
  const at = Date.now();
  if (!config) return { reason: "start-failed", message, settings: [], at };
  const all = [...names];
  const missing = all.filter((name) => settings?.[name] === undefined);
  return missing.length > 0
    ? { reason: "missing-setting", message, settings: missing, at }
    : { reason: "invalid-setting", message, settings: all, at };
};

const hookFailureTag = (cause: Cause.Cause<unknown>): string => {
  const failure = cause.reasons.find(Cause.isFailReason);
  const named = (value: unknown): unknown =>
    typeof value === "object" && value !== null
      ? ((value as { _tag?: unknown })._tag ?? (value as { name?: unknown }).name)
      : undefined;
  const tag =
    failure !== undefined
      ? named(failure.error)
      : cause.reasons.some(Cause.isDieReason)
        ? (named(cause.reasons.find(Cause.isDieReason)?.defect) ?? "Defect")
        : "Interrupted";
  return typeof tag === "string" && /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u.test(tag)
    ? tag
    : "HookFailed";
};

/** To a caller who is not a member (a public path, a webhook's sender): that the app is not set up, naming nothing. */
/** When the host's worker says the app must have begun its response, from the call context. */
const firstResponseBy = (request: Request): number | undefined => {
  const header = request.headers.get(CALL_HEADER);
  if (header === null) return undefined;
  try {
    const at = (JSON.parse(header) as { readonly firstResponseBy?: unknown }).firstResponseBy;
    return typeof at === "number" && Number.isFinite(at) ? at : undefined;
  } catch {
    return undefined;
  }
};

const forCaller = (request: Request, failure: StartFailure): StartFailure =>
  Option.isSome(Session.fromHeader(request.headers.get(IDENTITY_HEADER)))
    ? failure
    : {
        reason: failure.reason,
        message: "The app is not set up yet.",
        settings: [],
        at: failure.at,
      };

const failureResponse = (failure: StartFailure) => {
  const hint =
    failure.reason === "missing-setting"
      ? `Set ${failure.settings.join(", ")} in the app's settings, then call again.`
      : failure.reason === "invalid-setting"
        ? `Fix the value of ${failure.settings.join(", ")} in the app's settings, then call again.`
        : "The app's code failed to start; see the message, fix the code and deploy again.";
  const body: StartFailureBody = { error: "app_not_started", failure, hint };
  return Response.json(body, {
    status: 503,
    headers: { [START_FAILURE_HEADER]: failure.reason, "retry-after": "60" },
  });
};

export { sqlMigration } from "./migrations.ts";

const cronString = (cron: Cron.Cron) => {
  const field = (values: ReadonlySet<number>, min: number, max: number) => {
    if (values.size === 0 || values.size === max - min + 1) return "*";
    return [...values].sort((a, b) => a - b).join(",");
  };
  return [
    field(cron.seconds, 0, 59),
    field(cron.minutes, 0, 59),
    field(cron.hours, 0, 23),
    field(cron.days, 1, 31),
    field(cron.months, 1, 12),
    field(cron.weekdays, 0, 6),
  ].join(" ");
};

const mcpRequest = (
  path: string,
  method: string,
  id: number,
  params: Record<string, unknown> = {},
) =>
  new Request(new URL(path, "http://app.internal"), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "executor-describe", version: "1" },
        },
      },
    }),
  });

const readJsonRpc = async (response: Response): Promise<JsonRpcReply | null> => {
  const text = await response.text();
  if (text.trimStart().startsWith("{")) return JSON.parse(text);
  const data = text.split("\n").find((line) => line.startsWith("data:"));
  return data === undefined ? null : JSON.parse(data.slice(5));
};

const refuse = (what: string) => () => Effect.die(new Error(`describe() runs without ${what}`));

/** A Durable Object SQL handle that refuses every statement. */
const noDatabase = {
  exec: () => {
    throw new Error("describe() runs without a database");
  },
  get databaseSize() {
    return 0;
  },
} as unknown as SqlStorage;

/** A registering entity's scheduled job, when it is a `ClusterCron`. */
const jobOf = (entity: {
  readonly type: string;
  readonly protocol: { readonly annotations: Context.Context<never> };
}): ScheduledJobDescription | undefined => {
  const schedule = Context.getOption(entity.protocol.annotations, ClusterCron.CronSchedule);
  if (Option.isNone(schedule)) return undefined;
  const { calculateNextRunFromPrevious, cron, skipIfOlderThan } = schedule.value;
  return {
    name: entity.type.replace(/^ClusterCron\//u, ""),
    cron: cronString(cron),
    timeZone: Option.match(cron.tz, {
      onNone: () => null,
      onSome: (zone) => DateTime.zoneToString(zone),
    }),
    next: Cron.next(cron, DateTime.nowUnsafe()).getTime(),
    calculateNextRunFromPrevious,
    skipIfOlderThanMs: Duration.toMillis(skipIfOlderThan),
  };
};

/** The app's MCP server, as its `server/discover` answers, or `null` with none at `mcpPath`. */
const discoverMcp = async (
  handler: (request: Request) => Promise<Response>,
  mcpPath: string,
): Promise<McpDescription | null> => {
  const response = await handler(mcpRequest(mcpPath, "server/discover", 1));
  if (response.status === 404) return null;
  const result = (await readJsonRpc(response).catch(() => null))?.result;
  const serverInfo = result?.serverInfo ?? result?._meta?.["io.modelcontextprotocol/serverInfo"];
  if (serverInfo === undefined)
    throw new Error(
      `The route at ${mcpPath} did not answer MCP's server/discover (status ${response.status}).`,
    );
  return {
    path: mcpPath,
    name: String(serverInfo.name),
    version: String(serverInfo.version),
    instructions: typeof result?.instructions === "string" ? result.instructions : null,
  };
};

const describeApp = async (appLayer: AppLayer, build: AppBuild): Promise<AppDescription> => {
  const mcpPath = build.mcpPath ?? "/mcp";
  const jobs: Array<ScheduledJobDescription> = [];
  const workflows: Array<string> = [];
  const sharding = Layer.succeed(
    Sharding.Sharding,
    new Proxy(
      {
        registerEntity: (entity: {
          readonly type: string;
          readonly protocol: { readonly annotations: Context.Context<never> };
        }) =>
          Effect.sync(() => {
            const job = jobOf(entity);
            if (job !== undefined) jobs.push(job);
          }),
        registerSingleton: () => Effect.void,
      } as Record<PropertyKey, unknown>,
      { get: (target, property) => target[property] ?? refuse("the cluster")() },
    ) as unknown as Sharding.Sharding["Service"],
  );
  const engine = Layer.succeed(
    WorkflowEngine.WorkflowEngine,
    new Proxy(
      {
        register: (workflow: { readonly _tag: string }) =>
          Effect.sync(() => workflows.push(workflow._tag)),
      } as Record<PropertyKey, unknown>,
      {
        get: (target, property) => target[property] ?? refuse("the workflow engine"),
      },
    ) as unknown as WorkflowEngine.WorkflowEngine["Service"],
  );
  const registered: Array<string> = [];
  const platform = Layer.mergeAll(
    sharding,
    engine,
    SqliteClient.layer({ db: noDatabase }),
    PublicRoutes.routerLayer(registered),
    FetchHttpClient.layer,
    KeyValueStore.layerMemory,
    Files.layer(undefined),
    ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
    Layer.succeed(DurableClock.InMemoryThreshold, Duration.zero),
  );
  const scope = Scope.makeUnsafe();
  const base = {
    contractVersion: CONTRACT_VERSION,
    appsVersion: build.appsVersion,
    effectVersion: build.effectVersion,
    accounts: [...Accounts.declarations],
    settings: [...Settings.declarations],
    publicPaths: [...Access.declarations.public],
    http: { firstResponseMs: Http.declarations.firstResponseMs },
    hooks: Accounts.hookCounts(),
  } as const;
  try {
    const exit = await Effect.runPromiseExit(
      Layer.buildWithScope(
        appLayer.pipe(Layer.provideMerge(platform)) as Layer.Layer<unknown, unknown, never>,
        scope,
      ),
    );
    if (Exit.isFailure(exit)) {
      return {
        ...base,
        mcp: "unknown",
        scheduledJobs: "unknown",
        workflows: "unknown",
        unknownReason: Cause.pretty(exit.cause),
        startFailure: classify(exit.cause, {}),
      };
    }
    const context = exit.value as Context.Context<HttpRouter.HttpRouter>;
    const handler = HttpEffect.toWebHandlerWith(context)(
      Context.get(context, HttpRouter.HttpRouter).asHttpEffect() as never,
    ) as (request: Request) => Promise<Response>;
    const discovered = await discoverMcp(handler, mcpPath).then(
      (found) => ({ found }),
      (error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) }),
    );
    if ("failed" in discovered)
      return {
        ...base,
        mcp: "unknown",
        scheduledJobs: jobs,
        workflows,
        unknownReason: discovered.failed,
        startFailure: null,
      };
    const mcp = discovered.found;
    const mounted = McpServer.declarations.paths.find((path) => path !== mcpPath);
    if (mcp === null && mounted !== undefined) {
      const message = `The app's MCP server is mounted at ${mounted}, but Executor reads an app's MCP server only at ${mcpPath}: mount it at ${mcpPath} (path: "${mcpPath}" in McpServer.layerHttpRequestScoped).`;
      return {
        ...base,
        mcp: null,
        scheduledJobs: jobs,
        workflows,
        unknownReason: message,
        startFailure: { reason: "start-failed", message, settings: [], at: Date.now() },
      };
    }
    const unregistered = Events.unregistered();
    if (unregistered.length > 0) {
      const message = `${unregistered.map((name) => `"${name}"`).join(", ")} ${unregistered.length === 1 ? "is an event" : "are events"} the app declares with McpServer.event but no MCP server of the app registers with McpServer.events.`;
      return {
        ...base,
        events: Events.described(),
        mcp,
        scheduledJobs: jobs,
        workflows,
        unknownReason: message,
        startFailure: { reason: "start-failed", message, settings: [], at: Date.now() },
      };
    }
    const named = PublicRoutes.publicValueOfParameterRoute(Access.declarations.public, registered);
    if (named !== undefined) {
      const parts = named.route.split("/").filter((part) => part !== "");
      const fixed = parts.slice(
        0,
        parts.findIndex((part) => part.startsWith(":")),
      );
      const message = `${named.path} is declared public, but no route is registered as ${named.path}: it is one value of ${named.route}. Public paths name routes as they are registered: declare ${named.route} or /${fixed.join("/")}/*.`;
      return {
        ...base,
        mcp,
        scheduledJobs: jobs,
        workflows,
        unknownReason: message,
        startFailure: { reason: "start-failed", message, settings: [], at: Date.now() },
      };
    }
    return {
      ...base,
      events: Events.described(),
      mcp:
        mcp === null || McpServer.declarations.tools.length === 0
          ? mcp
          : { ...mcp, ownTools: [...McpServer.declarations.tools] },
      scheduledJobs: jobs,
      workflows,
      unknownReason: null,
      startFailure: null,
    };
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
};

/** The Durable Object class the host runs as a facet (the entry's `App` export). */
export type AppClass = new (
  ctx: DurableObjectState,
  env: AppEnv,
) => DurableObject<AppEnv> & AppObject;
/** The bundle's default export. */
export type EntrypointClass = new (
  ctx: ExecutionContext,
  env: AppEnv,
) => WorkerEntrypoint<AppEnv> & AppEntrypoint;

/**
 * The bundle's default export: `describe()`, with no object and no database.
 * The build step calls this in the bundle's entry (see `entrySource`).
 */
export const makeEntrypoint = (appLayer: AppLayer, build: AppBuild): EntrypointClass =>
  class Entrypoint extends WorkerEntrypoint<AppEnv> implements AppEntrypoint {
    describe(): Promise<AppDescription> {
      return describeApp(appLayer, build);
    }
  };

// external: workerd hands an app a compressed request's body still compressed, so it counts against the compressed content-length the client declared.
// external: FixedLengthStream errors its readable side when the body runs past or stops short of its length, so the pipe's error is the readable side's error, which the app reads.
const asDeclared = (request: Request): Request => {
  const length = request.headers.get("content-length");
  if (request.body === null || length === null || !/^\d{1,15}$/u.test(length)) return request;
  const exact = new FixedLengthStream(Number(length));
  void request.body.pipeTo(exact.writable).catch(() => undefined);
  return new Request(request, { body: exact.readable, duplex: "half" } as RequestInit);
};

/**
 * Wrap the app's Layer as the Durable Object class the host loads (the entry's
 * `App` export). The build step calls this in the bundle's entry; authors never do.
 */
export const makeApp = (
  appLayer: AppLayer,
  build: AppBuild,
  options: RuntimeOptions = {},
): AppClass => {
  const resumeBoundMs = options.resumeBoundMs ?? 30_000;
  const runnerStorage = options.runnerStorage ?? "sql";
  const retention: Retention.Periods = { ...Retention.defaultPeriods, ...options.retention };
  const jobGuard = options.jobGuard ?? true;

  class App extends DurableObject<AppEnv> implements AppObject {
    #resident: Resident | undefined;
    #building: Promise<Resident> | undefined;
    /** Calls open now, a streaming response counting until its body ends. */
    #active = 0;
    #openCalls = 0;

    /** Workflow bodies executing in memory now. */
    #running = 0;
    #lastWrite = 0;
    /**
     * Why the last start failed, until a start succeeds. Kept in storage: the host lets a copy
     * that could not start go, and the next copy must still say why.
     */
    get #failure(): StartFailure | undefined {
      return this.ctx.storage.kv.get<StartFailure>(START_FAILURE_KEY);
    }
    set #failure(value: StartFailure | undefined) {
      if (value === undefined) this.ctx.storage.kv.delete(START_FAILURE_KEY);
      else this.ctx.storage.kv.put(START_FAILURE_KEY, value);
    }
    /** The settings the last start read, to tell a missing setting from an invalid one. */
    #settingsSeen: Readonly<Record<string, string>> | undefined;
    /** Entity types of the app's ClusterCron jobs, from the resident runner. */
    readonly #crons = new Set<string>();
    /** The scheduled jobs and workflows that registered at this copy's start, with its real settings. */
    #startedJobs: Array<ScheduledJobDescription> = [];
    #startedWorkflows: Array<string> = [];
    /** What started, for the host's next `settle()` or `wake()`; sent once per start. */
    #startedDescription: AppDescription | undefined;
    /** Every entity type the running code registered (workflows, their clocks, jobs). */
    readonly #types = new Set<string>();
    #lastWake: number | null = null;
    #startSteps: {
      settingsMs?: number;
      layerMs?: number;
      tablesMs?: number;
      describeMs?: number;
    } = {};
    #wasBusy = false;
    #kick: ReturnType<typeof setTimeout> | undefined;
    readonly #telemetry = makeTelemetry();
    readonly #recorder = makeRecorder();

    constructor(ctx: DurableObjectState, env: AppEnv) {
      super(ctx, env);
      Events.emittingBuild.current = env.EXECUTOR_APP_BUILD ?? null;
    }

    #pagesKick: ReturnType<typeof setTimeout> | undefined;
    #pagesOwed = false;
    #paging: Promise<void> | undefined;
    #reporting: Promise<void> | undefined;

    /** Soon (debounced, after the statement's transaction): tell the host the app's data changed. */
    #pagesChanged() {
      if (this.#pagesKick !== undefined) return;
      this.#pagesKick = setTimeout(() => {
        this.#pagesKick = undefined;
        if (this.#active > 0) {
          this.#pagesOwed = true;
          return;
        }
        const pages = this.env.EXECUTOR?.pages;
        if (pages === undefined) return;
        this.#paging = pages
          .changed()
          .catch(() => {})
          .finally(() => {
            this.#paging = undefined;
          });
        this.ctx.waitUntil(this.#paging);
      }, 25);
    }

    /**
     * Send a change notice still waiting out its debounce now, before the app reports its
     * status: the host may stop the app as soon as it reads that it is idle.
     */
    async #flushPages() {
      if (this.#pagesKick === undefined) return;
      clearTimeout(this.#pagesKick);
      this.#pagesKick = undefined;
      await this.env.EXECUTOR?.pages?.changed().catch(() => {});
    }

    /** The object's SQL handle, noting every write to the cluster's tables and to the app's own. */
    #sql(): SqlStorage {
      const sql = this.ctx.storage.sql;
      return new Proxy(sql, {
        get: (target, property) => {
          if (property === "exec") {
            return (query: string, ...bindings: Array<unknown>) => {
              const cursor = target.exec(query, ...bindings);
              if (/cluster_/iu.test(query) && /^\s*(insert|update|delete|replace)/iu.test(query)) {
                this.#lastWrite = Date.now();
                this.#schedule();
              } else if (
                authorWrite.test(query) &&
                !/effect_sql_migrations|apps_runs/iu.test(query)
              ) {
                this.#pagesChanged();
              }
              return cursor;
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }

    /** The client takes `storage.sql` when given `storage` (it needs `storage` for transactions). */
    #sqlLayer() {
      const sql = this.#sql();
      const storage = new Proxy(this.ctx.storage, {
        get: (target, property) => {
          if (property === "sql") return sql;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return SqliteClient.layer({ db: sql, storage });
    }

    /**
     * The one place the wrapper reads Effect's own tables: the next wake comes from
     * `cluster_messages`. Check the columns it reads, so a change in a later Effect
     * fails loudly at start instead of silently losing wakes. An app that registered no
     * entity code has no wake to lose, so it reads no table.
     */
    #checkClusterTables() {
      if (this.#types.size === 0 && this.#crons.size === 0 && this.#startedWorkflows.length === 0)
        return;
      const columns = new Set(
        [
          ...this.ctx.storage.sql.exec<{ name: string }>(
            "SELECT name FROM pragma_table_info('cluster_messages')",
          ),
        ].map((row) => row.name),
      );
      const missing = ["processed", "deliver_at"].filter((name) => !columns.has(name));
      if (missing.length > 0) {
        throw new Error(
          `apps: cluster_messages has no ${missing.join(", ")} column. This Effect version stores cluster messages differently from the ${build.effectVersion} the runtime was built against; wakes would be lost.`,
        );
      }
    }

    #one(query: string, ...bindings: Array<unknown>): number | null {
      try {
        const value = this.ctx.storage.sql.exec<{ v: number | null }>(query, ...bindings).one().v;
        return value === null ? null : Number(value);
      } catch {
        return null;
      }
    }

    /** Registered jobs with no unprocessed message: their next run is not stored yet. */
    #unscheduledJobs(): number {
      let missing = 0;
      for (const type of this.#crons) {
        const stored = this.#one(
          "SELECT count(*) AS v FROM cluster_messages WHERE entity_type = ? AND processed = 0",
          type,
        );
        if (stored === null || stored === 0) missing += 1;
      }
      return missing;
    }

    /**
     * The entity types this version's code registers, kept in the app's database so that
     * even a copy that has not started its runner can tell parked work from due work. Replaced
     * at every start; a start that would record the same types writes nothing, so a restart of
     * an app with no cluster work does not dirty its storage.
     */
    #storeTypes() {
      const sql = this.ctx.storage.sql;
      const stored = this.#storedTypes();
      if (
        stored !== undefined &&
        stored.size === this.#types.size &&
        [...this.#types].every((type) => stored.has(type))
      )
        return;
      if (stored === undefined && this.#types.size === 0) return;
      sql.exec("CREATE TABLE IF NOT EXISTS apps_entity_types (entity_type TEXT PRIMARY KEY)");
      sql.exec("DELETE FROM apps_entity_types");
      for (const type of this.#types)
        sql.exec("INSERT OR IGNORE INTO apps_entity_types (entity_type) VALUES (?)", type);
    }

    /** The entity types a previous start recorded, or `undefined` when the table is not there. */
    #storedTypes(): Set<string> | undefined {
      try {
        return new Set(
          this.ctx.storage.sql
            .exec<{ entity_type: string }>("SELECT entity_type FROM apps_entity_types")
            .toArray()
            .map((row) => row.entity_type),
        );
      } catch {
        return undefined;
      }
    }

    #storeType(type: string) {
      const sql = this.ctx.storage.sql;
      sql.exec("CREATE TABLE IF NOT EXISTS apps_entity_types (entity_type TEXT PRIMARY KEY)");
      sql.exec("INSERT OR IGNORE INTO apps_entity_types (entity_type) VALUES (?)", type);
    }

    /**
     * Messages for code this version does not register (after a rollback, or once a workflow or
     * job is deleted) are parked: Effect leaves them unprocessed, and they count neither as due
     * work nor as the next wake. A later version that registers the code again picks them up.
     */
    #parkedWhere(): string | undefined {
      if (
        this.#one(
          "SELECT count(*) AS v FROM sqlite_master WHERE type = 'table' AND name = 'apps_entity_types'",
        ) !== 1
      ) {
        return undefined;
      }
      const unknown = "SELECT entity_type FROM apps_entity_types";
      // external: the workflow engine registers its clock entity whatever the code has, and a clock shares its execution's id.
      return `(cluster_messages.entity_type NOT IN (${unknown}) OR (cluster_messages.entity_type LIKE 'Workflow/-/%' AND cluster_messages.entity_id IN (
        SELECT w.entity_id FROM cluster_messages w
        WHERE w.entity_type LIKE 'Workflow/%' AND w.entity_type NOT LIKE 'Workflow/-/%' AND w.entity_type NOT IN (${unknown}))))`;
    }

    #known(): string {
      const parked = this.#parkedWhere();
      return parked === undefined ? "" : `AND NOT ${parked}`;
    }

    /** The earliest unprocessed message with a delivery time, for code this version has. */
    #due(): number | null {
      const now = Date.now();
      Retries.ensureTable(this.ctx.storage.sql);
      const due = this.#one(
        `SELECT min(deliver_at) AS v FROM cluster_messages WHERE processed = 0 AND deliver_at IS NOT NULL ${this.#known()} AND NOT ${Retries.retryingWhere}`,
        now,
      );
      const retry = this.#retrying() > 0 ? Retries.nextRetry(this.ctx.storage.sql, now) : null;
      return due === null ? retry : retry === null ? due : Math.min(due, retry);
    }

    /**
     * Stored requests with no delivery time and no reply yet: a run in progress, or one a copy that
     * was stopped left to resume. Not counted while they wait out a retry delay.
     */
    #pending(): number {
      Retries.ensureTable(this.ctx.storage.sql);
      return (
        this.#one(
          `SELECT count(*) AS v FROM cluster_messages WHERE processed = 0 AND deliver_at IS NULL ${this.#known()} AND NOT ${Retries.retryingWhere}`,
          Date.now(),
        ) ?? 0
      );
    }

    /** Unprocessed messages whose run failed and that Effect will retry after a delay. */
    #retrying(): number {
      Retries.ensureTable(this.ctx.storage.sql);
      return (
        this.#one(
          `SELECT count(*) AS v FROM cluster_messages WHERE processed = 0 ${this.#known()} AND ${Retries.retryingWhere}`,
          Date.now(),
        ) ?? 0
      );
    }

    /** Unprocessed messages already due, for code this version has: being run now, or about to be. */
    #overdue(): number {
      return (
        this.#one(
          `SELECT count(*) AS v FROM cluster_messages WHERE processed = 0 AND deliver_at IS NOT NULL AND deliver_at <= ? ${this.#known()} AND NOT ${Retries.retryingWhere}`,
          Date.now(),
          Date.now(),
        ) ?? 0
      );
    }

    /** Unprocessed runs for code this version does not register, by workflow or scheduled job. */
    #parked(): Array<ParkedRuns> {
      const parked = this.#parkedWhere();
      if (parked === undefined) return [];
      const rows = this.ctx.storage.sql
        .exec<{ entity_type: string; entity_id: string; tag: string }>(
          `WITH parked AS (SELECT entity_type, entity_id, tag FROM cluster_messages WHERE processed = 0 AND ${parked})
          SELECT entity_type, entity_id, tag FROM parked WHERE entity_type NOT LIKE 'Workflow/-/%'
          UNION ALL
          SELECT DISTINCT w.entity_type, p.entity_id, p.tag FROM parked p JOIN cluster_messages w
            ON w.entity_id = p.entity_id AND w.entity_type LIKE 'Workflow/%' AND w.entity_type NOT LIKE 'Workflow/-/%'
          WHERE p.entity_type LIKE 'Workflow/-/%'`,
        )
        .toArray();
      const runs = new Map<string, Set<string> | number>();
      for (const row of rows) {
        if (row.entity_type.startsWith("ClusterCron/")) {
          const count = runs.get(row.entity_type);
          runs.set(
            row.entity_type,
            (typeof count === "number" ? count : 0) + (row.tag === "run" ? 1 : 0),
          );
        } else {
          const ids = runs.get(row.entity_type);
          const set = ids instanceof Set ? ids : new Set<string>();
          set.add(row.entity_id);
          runs.set(row.entity_type, set);
        }
      }
      return [...runs]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([type, value]) => ({
          kind: type.startsWith("ClusterCron/")
            ? "scheduled-job"
            : type.startsWith("Workflow/")
              ? "workflow"
              : "entity",
          name: type.replace(/^(ClusterCron|Workflow)\//u, ""),
          runs: typeof value === "number" ? value : value.size,
        }));
    }

    #layer() {
      const env = this.env;
      const capabilities = env.EXECUTOR;
      const host = Layer.succeed(Host, {
        capabilities,
        appId: env.EXECUTOR_APP_ID,
        appUrl: env.EXECUTOR_APP_URL,
      });
      const sql = this.#sqlLayer();
      const sqlStorage = this.ctx.storage.sql;
      /**
       * Effect's `SqlMessageStorage`, with `unprocessedMessages` filtered (see `Retries.hold`): a
       * fresh runner delivers every unprocessed message at once, so a request waiting out a
       * recorded retry delay, and its entity's other requests, are held back and their claim
       * released with `resetAddress`. Relies on `unprocessedMessages` claiming only what it
       * returns, and on Sharding reading new work only through it. If Effect read messages another
       * way, held requests would run early (more attempts than Effect left running would make);
       * if a claim stopped being released by `resetAddress`, a held request would wait for the
       * ten-minute storage poll. `apps-next-failing` and the kill-during-retries test catch both.
       */
      const heldStorage = Layer.effect(
        MessageStorage.MessageStorage,
        Effect.map(Effect.service(MessageStorage.MessageStorage), (upstream) =>
          MessageStorage.MessageStorage.of({
            ...upstream,
            unprocessedMessages: (shardIds, options) =>
              Effect.flatMap(upstream.unprocessedMessages(shardIds, options), (messages) => {
                const now = Date.now();
                Retries.ensureTable(sqlStorage);
                const hold = (message: (typeof messages)[number]) =>
                  message._tag !== "IncomingRequest"
                    ? undefined
                    : Retries.hold(
                        sqlStorage,
                        message.envelope.address.entityType,
                        message.envelope.address.entityId,
                        String(message.envelope.requestId),
                        now,
                      );
                const held = messages.filter((message) => hold(message) !== undefined);
                if (held.length === 0) return Effect.succeed(messages);
                return Effect.as(
                  Effect.forEach(
                    held.filter((message) => hold(message) === "later"),
                    (message) => upstream.resetAddress(message.envelope.address),
                    { discard: true },
                  ),
                  messages.filter((message) => !held.includes(message)),
                );
              }),
          }),
        ),
      ).pipe(Layer.provide(SqlMessageStorage.layer));
      const cluster = Sharding.layer
        .pipe(
          Layer.provideMerge(Runners.layerNoop),
          Layer.provideMerge(heldStorage),
          Layer.provide([
            runnerStorage === "memory"
              ? RunnerStorage.layerMemory
              : Layer.orDie(SqlRunnerStorage.layer),
            RunnerHealth.layerNoop,
          ]),
          Layer.provide(
            ShardingConfig.layerFromEnv({
              entityMessagePollInterval: Duration.minutes(10),
              // external: each stored cluster message carries its shard id, so shardsPerGroup cannot change once an app has data.
              shardsPerGroup: SHARDS_PER_GROUP,
            }),
          ),
        )
        .pipe(
          Layer.provide([sql, Digest.layerWebCrypto]),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
        );
      const engine = Layer.effect(
        WorkflowEngine.WorkflowEngine,
        Effect.map(Effect.service(WorkflowEngine.WorkflowEngine), (upstream) =>
          WorkflowEngine.WorkflowEngine.of({
            ...upstream,
            register: (workflow, execute) =>
              Effect.andThen(
                Effect.sync(() => {
                  if (!this.#startedWorkflows.includes(workflow._tag))
                    this.#startedWorkflows.push(workflow._tag);
                }),
                upstream.register(workflow, (payload, executionId) =>
                  Effect.suspend(() => {
                    this.#running += 1;
                    return execute(payload, executionId);
                  }).pipe(
                    Effect.ensuring(
                      Effect.sync(() => {
                        this.#running -= 1;
                        this.#schedule();
                      }),
                    ),
                  ),
                ),
              ),
          }),
        ),
      ).pipe(Layer.provide(sql));
      const crons = this.#crons;
      const types = this.#types;
      /**
       * Effect's `Sharding`, with `registerEntity` wrapped: it records each registered entity type
       * (parking), counts scheduled jobs, observes each request's outcome for the retry record
       * (`Retries.observe`, keyed by the handler's `requestId`), and passes a `defectRetryPolicy`
       * that continues Effect's restart backoff from that record (`Retries.restartPolicy`, only
       * where the entity sets none). Relies on handlers receiving `(payload, { requestId })` and on
       * the restart step running after the handler's own exit. If either changed, a failing job
       * would restart its backoff at every wake again; `apps-next-failing` measures it.
       */
      const sharding = Layer.effect(
        Sharding.Sharding,
        Effect.map(Effect.service(Sharding.Sharding), (upstream) =>
          Sharding.Sharding.of({
            ...upstream,
            registerEntity: (entity, handlers, options) => {
              if (
                Option.isSome(
                  Context.getOption(entity.protocol.annotations, ClusterCron.CronSchedule),
                )
              ) {
                crons.add(entity.type);
                const job = jobOf(entity);
                if (job !== undefined && !this.#startedJobs.some((seen) => seen.name === job.name))
                  this.#startedJobs.push(job);
              }
              if (!types.has(entity.type)) {
                types.add(entity.type);
                // external: ClusterWorkflowEngine registers some entities lazily, after the runner starts.
                this.#storeType(entity.type);
              }
              const sql = this.ctx.storage.sql;
              if (options?.defectRetryPolicy !== undefined)
                return upstream.registerEntity(entity, handlers, options);
              Retries.ensureTable(sql);
              const observed = Effect.flatMap(handlers, (built) =>
                Effect.map(Effect.service(Entity.CurrentAddress), (address) =>
                  Retries.observe(
                    sql,
                    entity.type,
                    address.entityId,
                    built as Record<string, unknown>,
                  ),
                ),
              ) as unknown as typeof handlers;
              return upstream.registerEntity(entity, observed, {
                ...options,
                defectRetryPolicy: Retries.restartPolicy(sql, entity.type),
              });
            },
          }),
        ),
      );
      const wrappedSharding = sharding.pipe(Layer.provide(cluster));
      const workflowEngine = engine.pipe(
        Layer.provide(ClusterWorkflowEngine.layer),
        Layer.provide(wrappedSharding),
        Layer.provide(cluster),
      );
      const clusterServices = Layer.mergeAll(
        wrappedSharding,
        workflowEngine,
        Layer.effect(MessageStorage.MessageStorage, Effect.service(MessageStorage.MessageStorage)),
      ).pipe(Layer.provide(cluster));
      const background = Layer.mergeAll(
        this.#recorder.layer.pipe(Layer.provide(Layer.mergeAll(clusterServices, sql))),
        Layer.effect(
          MessageStorage.MessageStorage,
          Effect.service(MessageStorage.MessageStorage),
        ).pipe(Layer.provide(cluster)),
      );

      const readSettings =
        capabilities === undefined
          ? Effect.succeed({ values: {}, url: null as string | null })
          : Effect.flatMap(
              Effect.promise(() => {
                const asked = Date.now();
                return capabilities.settings.read().finally(() => {
                  this.#startSteps.settingsMs = Date.now() - asked;
                });
              }),
              (result) =>
                result.ok
                  ? Effect.succeed({ values: result.value.values, url: result.value.url })
                  : Effect.die(new Error(result.error.message)),
            );
      const settingsOnFirstLookup = Layer.unwrap(
        Effect.map(
          Effect.cached(
            Effect.tap(readSettings, ({ values }) =>
              Effect.sync(() => {
                this.#settingsSeen = values;
              }),
            ),
          ),
          (loaded) =>
            ConfigProvider.layer(
              ConfigProvider.make((path) =>
                Effect.flatMap(loaded, ({ values, url }) =>
                  Settings.configProvider(values, url).load(path),
                ),
              ),
            ),
        ),
      );

      const platform = Layer.mergeAll(
        background,
        sql,
        PublicRoutes.routerLayer([]),
        FetchHttpClient.layer,
        KeyValueStore.layerSql({ table: "apps_key_value" }).pipe(Layer.provide(sql)),
        Files.layer(capabilities?.files),
        host,
        this.#telemetry.layer,
        settingsOnFirstLookup,
        ErrorReporter.layer([Defects.reporter], { mergeWithExisting: true }),
        Layer.succeed(DurableClock.InMemoryThreshold, Duration.zero),
      );
      return appLayer.pipe(Layer.provideMerge(platform));
    }

    #runtime(): Promise<Resident> {
      if (this.#resident !== undefined) return Promise.resolve(this.#resident);
      this.#building ??= (async () => {
        const started = Date.now();
        this.#startSteps = {};
        this.#settingsSeen = undefined;
        this.#crons.clear();
        this.#types.clear();
        const scope = Scope.makeUnsafe();
        this.#startedJobs = [];
        this.#startedWorkflows = [];
        const missingAtStart = new Set<string>();
        const exit = await Effect.runPromiseExit(
          Layer.buildWithScope(this.#layer() as Layer.Layer<unknown, unknown, never>, scope).pipe(
            Effect.provideService(Settings.CurrentMissing, missingAtStart),
          ),
        );
        const built = Date.now();
        this.#startSteps.layerMs = built - started;
        if (Exit.isFailure(exit)) {
          await Effect.runPromise(Scope.close(scope, exit));
          const failure = classify(exit.cause, this.#settingsSeen, [...missingAtStart]);
          this.#failure = failure;
          this.#telemetry.note(`apps: the app could not start (${failure.reason})`, {
            settings: failure.settings.join(","),
          });
          throw new StartFailed(failure);
        }
        this.#failure = undefined;
        const context = exit.value as Context.Context<HttpRouter.HttpRouter>;
        const router = Context.get(context, HttpRouter.HttpRouter);
        const handler = HttpEffect.toWebHandlerWith(context)(
          Effect.interruptible(router.asHttpEffect()) as never,
        ) as (request: Request, context?: Context.Context<never>) => Promise<Response>;
        try {
          this.#checkClusterTables();
          this.#storeTypes();
        } catch (error) {
          await Effect.runPromise(
            Scope.close(scope, Exit.die(error)).pipe(Effect.timeout("2 seconds"), Effect.ignore),
          );
          const failure = classify(Cause.die(error), this.#settingsSeen, []);
          this.#failure = failure;
          this.#telemetry.note(`apps: the app could not start (${failure.reason})`, {
            settings: "",
          });
          throw new StartFailed(failure);
        }
        const stored = Date.now();
        this.#startSteps.tablesMs = stored - built;
        const discovered = await discoverMcp(handler, build.mcpPath ?? "/mcp").then(
          (found) => ({ mcp: found, reason: null }),
          (error: unknown) => ({
            mcp: "unknown" as const,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
        this.#startedDescription = {
          contractVersion: CONTRACT_VERSION,
          appsVersion: build.appsVersion,
          effectVersion: build.effectVersion,
          accounts: [...Accounts.declarations],
          settings: [...Settings.declarations],
          publicPaths: [...Access.declarations.public],
          http: { firstResponseMs: Http.declarations.firstResponseMs },
          hooks: Accounts.hookCounts(),
          events: Events.described(),
          mcp: discovered.mcp,
          scheduledJobs: [...this.#startedJobs],
          workflows: [...this.#startedWorkflows],
          unknownReason: discovered.reason,
          startFailure: null,
        };
        const resident = {
          context: context as Context.Context<never>,
          scope,
          handler,
          builtAt: Date.now(),
        };
        this.#resident = resident;
        this.#startSteps.describeMs = resident.builtAt - stored;
        this.#telemetry.note("apps: runner started", {
          ms: resident.builtAt - started,
          ...this.#startSteps,
        });
        return resident;
      })().finally(() => {
        this.#building = undefined;
      });
      return this.#building;
    }

    async #run<A, E, R>(effect: Effect.Effect<A, E, R>): Promise<A> {
      const resident = await this.#runtime();
      return Effect.runPromiseWith(resident.context)(effect as Effect.Effect<A, E, never>);
    }

    async #enter<A>(f: () => Promise<A>): Promise<A> {
      this.#active += 1;
      try {
        return await f();
      } finally {
        this.#active -= 1;
        this.#schedule();
      }
    }

    #status(): AppStatus {
      const failure = this.#failure;
      if (failure !== undefined && this.#resident === undefined) {
        return {
          inFlight: false,
          openCalls: this.#openCalls,
          reasons: [failure.reason === "start-failed" ? "failed" : "needs-setup"],
          next: null,
          askAgainAt: this.#openCalls > 0 ? Date.now() + OPEN_CALL_RECHECK_MS : null,
          failure,
          parked: this.#parked(),
          databaseBytes: this.#databaseBytes(),
          isolate: isolateId(),
          build: this.env.EXECUTOR_APP_BUILD ?? null,
        };
      }
      const now = Date.now();
      const reasons: Array<string> = [];
      // external: across RPC the app cannot always tell when a streamed body it returned has been read to the end, so the host counts open calls.
      if (this.#building !== undefined) reasons.push("building");
      const resident = this.#resident;
      const pending = this.#pending();
      if (resident !== undefined) {
        if (this.#running > 0) reasons.push("workflow");
        if (pending > 0) reasons.push("pending");
        if (this.#overdue() > 0) reasons.push("due");
        if (this.#retrying() > 0) reasons.push("retrying");
        // external: until a ClusterCron's next run is stored, its schedule exists only in memory and an abort loses it.
        if (jobGuard && this.#unscheduledJobs() > 0) reasons.push("scheduling");
        if (now - this.#lastWrite < QUIET_MS) reasons.push("writing");
        // external: a catalog refreshed after its listing answered runs in no request, so only this count keeps the host from stopping the app under it.
        if (CatalogStore.backgroundRefreshes() > 0) reasons.push("refreshing");
      }
      const due = this.#due();
      const resume = resident === undefined && pending > 0 ? now : null;
      const bound = this.#running > 0 || pending > 0 ? now + resumeBoundMs : null;
      const next = [due, resume, bound].reduce<number | null>(
        (earliest, at) =>
          at === null ? earliest : earliest === null ? at : Math.min(earliest, at),
        null,
      );
      const busy = reasons.filter((reason) => reason !== "retrying");
      const long = busy.some(
        (reason) => reason === "workflow" || reason === "pending" || reason === "due",
      );
      return {
        inFlight: busy.length > 0,
        openCalls: this.#openCalls,
        reasons: [...new Set(reasons)],
        next,
        askAgainAt:
          busy.length === 0
            ? this.#openCalls > 0
              ? now + OPEN_CALL_RECHECK_MS
              : null
            : long
              ? now + resumeBoundMs
              : now + QUIET_MS,
        failure: null,
        parked: this.#parked(),
        databaseBytes: this.#databaseBytes(),
        isolate: isolateId(),
        build: this.env.EXECUTOR_APP_BUILD ?? null,
      };
    }

    /**
     * Soon (debounced): tell the host when the next wake is due, and send telemetry. Never while
     * a call is in the app: the last call's leaving schedules it.
     */
    #schedule() {
      if (this.#active > 0) return;
      // external: workerd may drop the pending timers of a call that has ended, so a catalog refresh a listing left running is waited on past the call that left it.
      if (CatalogStore.backgroundRefreshes() > 0)
        this.ctx.waitUntil(Effect.runPromise(CatalogStore.backgroundSettled));
      if (this.#pagesOwed) {
        this.#pagesOwed = false;
        this.#pagesChanged();
      }
      if (this.#kick !== undefined) return;
      this.#kick = setTimeout(() => {
        this.#kick = undefined;
        if (this.#active > 0) return;
        this.#reporting = this.#report().finally(() => {
          this.#reporting = undefined;
        });
        this.ctx.waitUntil(this.#reporting);
      }, 25);
    }

    /** The answer to `settle()` and `wake()`, with what started if the host has not had it. */
    #settled(): Settled {
      const description = this.#startedDescription;
      this.#startedDescription = undefined;
      const eventsDropped = this.#dropExpiredEvents();
      const events = this.#pendingEvents();
      return {
        status: this.#answered(this.#status()),
        batch: this.#drain(),
        ...(description === undefined ? {} : { description }),
        ...(events.length === 0 ? {} : { events }),
        ...(eventsDropped === undefined ? {} : { eventsDropped }),
      };
    }

    /** The outbox's later columns, added in place to a table made before them. */
    #outboxColumns(): void {
      const columns = this.ctx.storage.sql
        .exec<{ name: string }>(`PRAGMA table_info(${Events.OUTBOX})`)
        .toArray();
      for (const column of Events.LATER_COLUMNS)
        if (!columns.some((existing) => column.startsWith(`${existing.name} `)))
          this.ctx.storage.sql.exec(`ALTER TABLE ${Events.OUTBOX} ADD COLUMN ${column}`);
    }

    /**
     * Delete the events the host has not taken within the store's event retention of their write,
     * and say how many and when the oldest was written. A row from before `written_at` existed
     * starts counting now.
     */
    #dropExpiredEvents(): { count: number; oldestAt: number } | undefined {
      if (!this.#outboxExists()) return undefined;
      this.#outboxColumns();
      const now = Date.now();
      this.ctx.storage.sql.exec(
        `UPDATE ${Events.OUTBOX} SET written_at = ? WHERE written_at IS NULL`,
        now,
      );
      const before = now - EVENT_RETENTION_MS;
      const expired = this.ctx.storage.sql
        .exec<{ count: number; oldest: number | null }>(
          `SELECT count(*) AS count, min(written_at) AS oldest FROM ${Events.OUTBOX} WHERE written_at < ?`,
          before,
        )
        .one();
      if (expired.count === 0 || expired.oldest === null) return undefined;
      this.ctx.storage.sql.exec(`DELETE FROM ${Events.OUTBOX} WHERE written_at < ?`, before);
      return { count: expired.count, oldestAt: expired.oldest };
    }

    #outboxExists(): boolean {
      return (
        this.ctx.storage.sql
          .exec<{ n: number }>(
            "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?",
            Events.OUTBOX,
          )
          .one().n > 0
      );
    }

    #pendingEvents(): Array<EmittedEvent> {
      if (!this.#outboxExists()) return [];
      this.#outboxColumns();
      return this.ctx.storage.sql
        .exec<{
          seq: number;
          name: string;
          event_id: string;
          occurred_at: number;
          data: string;
          member: string | null;
          build: string | null;
        }>(
          `SELECT seq, name, event_id, occurred_at, data, member, build FROM ${Events.OUTBOX} ORDER BY seq LIMIT ?`,
          EVENTS_PER_ANSWER,
        )
        .toArray()
        .map((row) => ({
          seq: row.seq,
          build: row.build,
          name: row.name,
          id: row.event_id,
          occurredAt: row.occurred_at,
          data: JSON.parse(row.data) as unknown,
          member: row.member,
        }));
    }

    async eventsTaken(through: number): Promise<void> {
      if (this.#outboxExists())
        this.ctx.storage.sql.exec(`DELETE FROM ${Events.OUTBOX} WHERE seq <= ?`, through);
    }

    #databaseBytes(): number | null {
      try {
        return this.ctx.storage.sql.databaseSize;
      } catch {
        return null;
      }
    }

    /**
     * The status the host is about to read in an answer (`wake()`, `settle()`): it learns from
     * that whether the app is idle and when it next wants waking, so a report after it has
     * nothing new to say and no `setWake` (and no extra alarm) follows.
     */
    #answered(status: AppStatus): AppStatus {
      this.#wasBusy = status.inFlight;
      this.#lastWake = status.next;
      return status;
    }

    async #report() {
      const { inFlight, next } = this.#status();
      const wasBusy = this.#wasBusy;
      // external: the host settles a settled app from its alarm, and an alarm that calls into the app while a call computes resets the host's object, so the app says it settled only once no call is in it.
      const held = wasBusy && !inFlight && this.#active > 0;
      const settled = wasBusy && !inFlight && !held;
      this.#wasBusy = held ? true : inFlight;
      const at = settled ? Date.now() : next;
      if (settled || at !== this.#lastWake) {
        try {
          await this.env.EXECUTOR?.clock.setWake(at);
          this.#lastWake = at;
        } catch (cause) {
          // external: a wake the host never heard of is lost for good, so keep it untold and tell it again shortly.
          this.#wasBusy = wasBusy;
          console.error("apps: could not tell the host when to wake the app", cause);
          this.#telemetry.note("apps: setWake failed", { at: at ?? "never", error: String(cause) });
          setTimeout(() => this.#schedule(), SET_WAKE_RETRY_MS);
        }
      }
      try {
        await this.#telemetry.flush(this.env.EXECUTOR?.telemetry);
      } catch (cause) {
        console.error("apps: telemetry export failed", cause);
      }
    }

    override async fetch(request: Request): Promise<Response> {
      this.#active += 1;
      this.#openCalls += 1;

      let response: Response;
      const slot: Defects.DefectSlot = { first: undefined };
      try {
        const resident = await this.#runtime();
        await Promise.all([this.#reporting, this.#paging]);
        const missingHere = new Set<string>();
        const deadline = firstResponseBy(request);
        const cut = deadline === undefined ? undefined : new AbortController();
        const timer =
          cut === undefined || deadline === undefined
            ? undefined
            : setTimeout(
                () => {
                  this.#telemetry.note(
                    "apps: a request was cut off at its first-response deadline",
                    {
                      url: request.url,
                    },
                  );
                  cut.abort(
                    new Error("The host answered the caller at its first-response deadline"),
                  );
                },
                Math.max(0, deadline - Date.now()),
              );
        const checked = asDeclared(request);
        const answered = await resident
          .handler(
            cut === undefined
              ? checked
              : new Request(checked, { signal: AbortSignal.any([checked.signal, cut.signal]) }),
            Context.make(Defects.CurrentDefectSlot, slot).pipe(
              Context.add(Settings.CurrentMissing, missingHere),
            ) as Context.Context<never>,
          )
          .finally(() => clearTimeout(timer));
        const missing = [...missingHere];
        response = Defects.withDefect(
          slot.first?.name === "ConfigError" && missing.length > 0
            ? failureResponse(
                forCaller(request, {
                  reason: "missing-setting",
                  message: slot.first.message,
                  settings: missing,
                  at: Date.now(),
                }),
              )
            : answered,
          slot,
        );
      } catch (cause) {
        this.#leave();
        if (cause instanceof StartFailed) return failureResponse(forCaller(request, cause.failure));
        throw cause;
      }
      response = await Defects.withRedactedFailure(
        request,
        response,
        firstResponseBy(request),
        slot,
      );
      if (response.body === null) {
        this.#leave();
        return response;
      }
      // external: pipeTo settles once the body has been sent or the client went away, even when the reader stops at a known length.
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      response.body.pipeTo(writable).then(
        () => this.#leave(),
        () => this.#leave(),
      );
      return new Response(readable, response);
    }

    #leave() {
      this.#active -= 1;
      this.#openCalls -= 1;
      this.#schedule();
    }

    /** The build this copy was loaded with; nothing else runs, so the host may ask before migrating. */
    async build(): Promise<string | null> {
      return this.env.EXECUTOR_APP_BUILD ?? null;
    }

    async status(): Promise<AppStatus> {
      await this.#flushPages();
      return this.#status();
    }

    /** Everything recorded since the host last asked, drained. */
    #drain(): TelemetryBatch | null {
      const telemetry = this.#telemetry.take();
      const records = this.#recorder.take();
      if (telemetry === undefined && records === undefined) return null;
      return {
        spans: telemetry?.spans ?? [],
        logs: telemetry?.logs ?? [],
        runs: records?.runs ?? [],
        steps: records?.steps ?? [],
        dropped: (telemetry?.dropped ?? 0) + (records?.dropped ?? 0),
      };
    }

    async settle(): Promise<Settled> {
      await this.#reconcile();
      await this.#flushPages();
      return this.#settled();
    }

    async cleanup(): Promise<Settled> {
      const storage = SqlMessageStorage.layer.pipe(
        Layer.provide([
          Digest.layerWebCrypto,
          ShardingConfig.layer({ shardsPerGroup: SHARDS_PER_GROUP }),
        ]),
        Layer.provideMerge(this.#sqlLayer()),
      );
      const until = Date.now() + CLEANUP_MS;
      const pruned = await Effect.runPromise(
        Effect.gen(function* () {
          let scheduled = 0;
          let workflows = 0;
          while (Date.now() < until) {
            const step = yield* Retention.prune(retention);
            scheduled += step.scheduled;
            workflows += step.workflows;
            if (step.scheduled + step.workflows === 0) break;
          }
          return { scheduled, workflows };
        }).pipe(
          Effect.provide(storage),
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              this.#telemetry.note("apps: cleanup failed", { cause: Cause.pretty(cause) });
              return { scheduled: 0, workflows: 0 };
            }),
          ),
        ),
      );
      this.#telemetry.note("apps: cleanup", pruned);
      return this.#settled();
    }

    /** Runs whose cancel was sent take their final status from the result Effect stored. Only on a live runner. */
    async #reconcile() {
      const resident = this.#resident;
      if (resident === undefined) return;
      await Effect.runPromiseWith(resident.context)(this.#recorder.reconcile);
    }

    /**
     * Drop the resident runner, so the next call builds one inside itself. The runner's
     * background fibers (the storage read loop) belong to the call that built them; once that
     * call has ended, workerd may discard their pending timers and leave them suspended, and a
     * later `pollStorage` then waits on a loop that never runs. Bounded: a runner stuck that
     * way may not finish closing, and is dropped regardless.
     */
    async #restart() {
      const resident = this.#resident;
      if (resident === undefined || this.#building !== undefined) return;
      this.#resident = undefined;
      const closed = Effect.runPromise(Scope.close(resident.scope, Exit.void)).then(
        () => true,
        () => true,
      );
      const timedOut = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000));
      if (!(await Promise.race([closed, timedOut])))
        console.warn("apps: the previous runner did not close in 2 s");
    }

    async wake(): Promise<Settled> {
      // external: restarting the runner under in-flight work interrupts it, and starts a second chain of a default-mode ClusterCron.
      if (this.#active === 0 && this.#running === 0 && this.#overdue() === 0) await this.#restart();
      try {
        await this.#enter(async () => {
          const poll = Effect.flatMap(
            Effect.service(Sharding.Sharding),
            (sharding) => sharding.pollStorage,
          );
          await this.#run(poll);
          // external: a storage read loads only messages already due when it runs, so read again until nothing due is left.
          const until = Date.now() + WAKE_DRAIN_MS;
          while (this.#overdue() > 0 && Date.now() < until) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            await this.#run(poll);
          }
          await this.#run(
            Retention.prune(retention).pipe(
              Effect.tap(({ scheduled, workflows, removed }) =>
                scheduled + workflows === 0
                  ? Effect.void
                  : Effect.sync(() => {
                      this.#recorder.stateCleared(removed);
                      this.#telemetry.note("apps: pruned ended runs", { scheduled, workflows });
                    }),
              ),
              Effect.catchCause((cause) =>
                Effect.sync(() =>
                  this.#telemetry.note("apps: pruning failed", { cause: Cause.pretty(cause) }),
                ),
              ),
            ),
          );
        });
      } catch (cause) {
        if (!(cause instanceof StartFailed)) throw cause;
      }
      const settleBy = Date.now() + WAKE_SETTLE_MS;
      while (Date.now() < settleBy) {
        const { inFlight, reasons } = this.#status();
        if (!inFlight || reasons.includes("workflow") || reasons.includes("pending")) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      this.ctx.waitUntil(this.#report());
      await this.#reconcile();
      await this.#flushPages();
      return this.#settled();
    }

    async migrate(): Promise<MigrateResult> {
      return this.#enter(async () => {
        const run = SqliteMigrator.run({
          loader: Migrator.fromRecord(build.migrations),
          table: MIGRATIONS_TABLE,
        }).pipe(Effect.provide(this.#sqlLayer()));
        const applied = await Effect.runPromise(
          run.pipe(Effect.mapError((error) => new Error(causeChain(error)))),
        );
        const known = new Set(
          Object.keys(build.migrations).map((key) => Number.parseInt(key.split("_")[0] ?? "", 10)),
        );
        const unknown = [
          ...this.ctx.storage.sql.exec<{ migration_id: number; name: string }>(
            `SELECT migration_id, name FROM ${MIGRATIONS_TABLE} ORDER BY migration_id`,
          ),
        ]
          .filter((row) => !known.has(row.migration_id))
          .map((row) => [row.migration_id, row.name] as const);
        return { applied: applied.map(([id, name]) => [id, name] as const), unknown };
      });
    }

    cancelRun(run: RunRef): Promise<Result<RunControlResult>> {
      return this.#enter(() => this.#run(this.#recorder.cancel(run)));
    }

    rerunRun(run: RunRef): Promise<Result<RunControlResult>> {
      return this.#enter(() => this.#run(this.#recorder.rerun(run)));
    }

    runJob(job: { readonly name: string }): Promise<Result<RunControlResult>> {
      return this.#enter(() => this.#run(this.#recorder.runJob(job.name)));
    }

    query(request: QueryRequest): Promise<Result<QueryResult>> {
      return this.#enter(async () => readOnlyQuery(this.ctx.storage, request));
    }

    async accountEvent(event: AccountEvent): Promise<AccountEventResult> {
      const traced = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        hostCall(
          event.invocation,
          event.trace === undefined
            ? effect
            : effect.pipe(
                Effect.withSpan(`account ${event.kind} ${event.account.name}`, {
                  parent: Tracer.externalSpan(event.trace),
                }),
              ),
        );
      return this.#enter(async () => {
        const profile =
          event.kind === "linked"
            ? await this.#run(traced(Accounts.runCheck(event.account)))
            : undefined;
        const externalId =
          profile?.status === "ok"
            ? (profile.info["externalId"] ?? null)
            : event.account.externalId;
        const exit = await this.#run(
          Effect.exit(
            traced(
              Accounts.runHooks(event, externalId).pipe(
                Effect.timeout(HOOK_LIMIT),
                Effect.provideService(
                  RunMember,
                  event.account.owner.kind === "user" ? event.account.owner.userId : null,
                ),
              ),
            ),
          ),
        );
        const answer = Exit.isSuccess(exit)
          ? { ok: true as const, profile }
          : {
              ok: false as const,
              error: { reason: "HookFailed", message: hookFailureTag(exit.cause) },
              profile,
            };
        if (event.kind === "unlinking") forget(event.account.name, event.account.owner);
        return answer;
      });
    }

    async checkAccount(account: AccountRef, call?: HostCall): Promise<Result<AccountProfile>> {
      return this.#enter(async () => ({
        ok: true as const,
        value: await this.#run(hostCall(call?.invocation, Accounts.runCheck(account))),
      }));
    }

    async checkCredential(
      account: AccountRef,
      credential: AccountCredential,
      call?: HostCall,
    ): Promise<Result<AccountProfile>> {
      return this.#enter(async () => ({
        ok: true as const,
        value: await this.#run(hostCall(call?.invocation, Accounts.runCheck(account, credential))),
      }));
    }

    async check(
      input: { readonly setting: string },
      call?: HostCall,
    ): Promise<Result<CheckResult>> {
      return this.#enter(async () => ({
        ok: true as const,
        value: await this.#run(hostCall(call?.invocation, Settings.runCheck(input.setting))),
      }));
    }
  }

  return App;
};

export { entrySource, type EntryOptions } from "./entry.ts";
