/**
 * The runtime wrapper: turns an app's `app` Layer into what the host loads, a
 * stateless `WorkerEntrypoint` (contract `AppEntrypoint`).
 *
 * Every method is one invocation. It builds the app's Layer afresh with Effect's
 * own services beneath it: `SqlClient` over the database the host lends this
 * invocation (`AppInvocation`, pull-based transactions), `HttpRouter`, a
 * single-process cluster (`SingleRunner`'s parts, state in SQL) with
 * `ClusterWorkflowEngine.layer`, `KeyValueStore` in a table, `FileSystem`,
 * `Config`, `Tracer` and `Logger` over the host's capabilities, and Effect's
 * fetch `HttpClient`. When the invocation ends it reports (`CallReport`) and
 * closes everything: nothing in memory carries over.
 *
 * - Only `wake()` runs a runner: it owns the shards, runs what is due, waits for
 *   what it started to finish or suspend, and stops. Every other invocation is a
 *   cluster client: work it starts (a workflow, a resume, a job run) is stored,
 *   and its report says `wake()` is due now. The host runs one `wake()` at a time,
 *   so no two runners ever run the same work.
 * - A `ClusterCron` is scheduled at runner start only when no run of it is
 *   stored, so the start-up of each `wake()` never adds a second chain of runs.
 * - Every `DurableClock.sleep` is stored (`InMemoryThreshold` 0): an in-memory
 *   timer dies with the invocation.
 *
 * `describe()` runs without a database: it builds the app's Layer against
 * stand-in services that record what the app registers (scheduled jobs,
 * workflows) and refuse any I/O.
 */
import { installRedirectGuard } from "./internal/redirect-guard.ts";
import { forget, heldSecrets } from "./internal/secrets.ts";
import { RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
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
  Schema,
  Scope,
  Tracer,
} from "effect";
import * as Digest from "effect/crypto/Digest";
import * as CatalogStore from "./internal/catalog-store.ts";
import { answeredWithResponse } from "./internal/route-answer.ts";
import * as Defects from "./internal/defects.ts";
import * as PublicRoutes from "./internal/public-routes.ts";
import * as RefusedSkills from "./internal/refused-skills.ts";
import {
  ClusterCron,
  ClusterError,
  ClusterWorkflowEngine,
  Entity,
  MessageStorage,
  RunnerHealth,
  Runners,
  RunnerStorage,
  Sharding,
  ShardingConfig,
  Snowflake,
  SqlMessageStorage,
  SqlRunnerStorage,
} from "effect/cluster";
import { FetchHttpClient, HttpEffect, HttpRouter } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import * as Reactivity from "effect/reactivity/Reactivity";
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
  type AppInvocation,
  type CallReport,
  type CheckResult,
  type ParkedRuns,
  CONTRACT_VERSION,
  EVENT_RETENTION_MS,
  EVENTS_PER_ANSWER,
  type EmittedEvent,
  type McpDescription,
  type MigrateResult,
  type Result,
  type RunControlResult,
  type RunRef,
  type ScheduledJobDescription,
  type SqlTxnCommand,
  type SqlTxnOutcome,
  CALL_HEADER,
  IDENTITY_HEADER,
  START_FAILURE_HEADER,
  type StartFailure,
  type StartFailureBody,
  type TelemetryBatch,
} from "./contract.ts";
import * as Files from "./internal/files.ts";
import * as Process from "./internal/process.ts";
import { Host, HostInvocation } from "./internal/host.ts";
import { makeRecorder } from "./internal/records.ts";
import { RunMember } from "./internal/member.ts";
import * as Retention from "./internal/retention.ts";
import * as Retries from "./internal/retries.ts";
import * as RpcSqlite from "./internal/rpc-sqlite-client.ts";
import { makeTelemetry } from "./internal/telemetry.ts";

const hostCall = <A, E, R>(invocation: string | undefined, effect: Effect.Effect<A, E, R>) =>
  invocation === undefined ? effect : Effect.provideService(effect, HostInvocation, invocation);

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
  /**
   * How long `wake()` runs due work before it stops taking more and lets what is running end.
   * What is left is due again at once, for the next `wake()`.
   */
  readonly wakeBudgetMs?: number | undefined;
  /**
   * How long a request waits, once its answer is out, for catalog refreshes it left running before
   * it stops them. A call that answers only once it has ended waits 10 seconds at most.
   */
  readonly backgroundMs?: number | undefined;
  /** `wake()`'s runner storage. Default `"sql"`. For experiments. */
  readonly runnerStorage?: "sql" | "memory" | undefined;
  /** How long ended runs are kept; the defaults are in `internal/retention.ts`. For experiments. */
  readonly retention?: Partial<Retention.Periods> | undefined;
}

const MIGRATIONS_TABLE = "apps_migrations";
const ENTITY_TYPES = "apps_entity_types";
/** Fixed for good: every stored cluster message carries the shard it was hashed to. */
const SHARDS_PER_GROUP = 1;
/** How long `cleanup()` keeps pruning before it answers. */
const CLEANUP_MS = 5_000;
/** How long closing an invocation's services may take before it is left to the platform. */
const CLOSE_MS = 2_000;
/** How long `wake()` waits for running work to end once it stops taking more (Effect's entity termination is 15 s). */
const WAKE_STOP_MS = 20_000;
/** How often `wake()` looks for due work and for whether what runs has settled. */
const WAKE_POLL_MS = 50;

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

interface Resident {
  readonly context: Context.Context<never>;
  readonly handler: (request: Request, context?: Context.Context<never>) => Promise<Response>;
}

/** Thrown inside an invocation when the app's Layer could not be built; carries the failure. */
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

/** The feeder a transaction's commands are pulled through, across Workers RPC. */
class Feeder extends RpcTarget {
  readonly #pull: (previous: SqlTxnOutcome | null) => Promise<SqlTxnCommand>;
  constructor(pull: (previous: SqlTxnOutcome | null) => Promise<SqlTxnCommand>) {
    super();
    this.#pull = pull;
  }
  next(previous: SqlTxnOutcome | null): Promise<SqlTxnCommand> {
    return this.#pull(previous);
  }
}

const makeFeeder = (pull: (previous: SqlTxnOutcome | null) => Promise<SqlTxnCommand>) =>
  new Feeder(pull);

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
    RpcSqlite.layer({ db: RpcSqlite.noDatabase, makeFeeder }),
    PublicRoutes.routerLayer(registered),
    FetchHttpClient.layer,
    KeyValueStore.layerMemory,
    Files.layer(undefined),
    Process.layer(undefined),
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
      answeredWithResponse(Context.get(context, HttpRouter.HttpRouter).asHttpEffect()) as never,
    ) as (request: Request) => Promise<Response>;
    RefusedSkills.refusedSkills.length = 0;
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
    const refusedSkills = [...RefusedSkills.refusedSkills];
    return {
      ...base,
      events: Events.described(),
      mcp:
        mcp === null
          ? mcp
          : {
              ...mcp,
              ...(McpServer.declarations.tools.length === 0
                ? {}
                : { ownTools: [...McpServer.declarations.tools] }),
              ...(refusedSkills.length === 0 ? {} : { refusedSkills }),
            },
      scheduledJobs: jobs,
      workflows,
      unknownReason: null,
      startFailure: null,
    };
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
};

/** The bundle's default export. */
export type EntrypointClass = new (
  ctx: ExecutionContext,
  env: AppEnv,
) => WorkerEntrypoint<AppEnv> & AppEntrypoint;

// external: workerd hands an app a compressed request's body still compressed, so it counts against the compressed content-length the client declared.
// external: FixedLengthStream errors its readable side when the body runs past or stops short of its length, so the pipe's error is the readable side's error, which the app reads.
const asDeclared = (request: Request): Request => {
  const length = request.headers.get("content-length");
  if (request.body === null || length === null || !/^\d{1,15}$/u.test(length)) return request;
  const exact = new FixedLengthStream(Number(length));
  void request.body.pipeTo(exact.writable).catch(() => undefined);
  return new Request(request, { body: exact.readable, duplex: "half" } as RequestInit);
};

/** Tables the runtime keeps for itself: a write to them changes nothing a page shows. */
const RUNTIME_TABLES =
  /\b(?:cluster_[a-z_]+|effect_sql_migrations|apps_migrations|apps_runs|apps_entity_types|apps_retry_delays)\b/iu;
const SCHEMA_CHANGE = /^\s*(?:create|alter|drop)\b/iu;
/** The runtime's own upkeep of the outbox (an emit is an `INSERT`, and does show). */
const OUTBOX_UPKEEP = new RegExp(`^\\s*(?:update|delete)\\b[\\s\\S]*\\b${Events.OUTBOX}\\b`, "iu");
const showsOnPages = (sql: string) =>
  !SCHEMA_CHANGE.test(sql) && !RUNTIME_TABLES.test(sql) && !OUTBOX_UPKEEP.test(sql);

/** `promise`, or `undefined` once `ms` have passed. */
const within = <A>(ms: number, promise: Promise<A>): Promise<A | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const closeWithin = (scope: Scope.Closeable, ms: number, exit: Exit.Exit<unknown, unknown>) =>
  within(
    ms,
    Effect.runPromise(Scope.close(scope, exit)).then(
      () => true,
      () => true,
    ),
  ).then((closed) => {
    if (closed === undefined)
      console.warn(`apps: the invocation's services did not close in ${ms} ms`);
  });

const cell = (
  results: ReadonlyArray<{ readonly rows: ReadonlyArray<ReadonlyArray<unknown>> }>,
  i: number,
) => {
  const value = results[i]?.rows[0]?.[0];
  return value === null || value === undefined ? null : Number(value);
};

/**
 * A cluster client's `Runners`: a message for the runner is only stored (Sharding stores it before
 * it notifies), and the host hears that `wake()` has work, so it need not wait for the report.
 */
const clientRunners = (queued: () => void) =>
  Layer.effect(
    Runners.Runners,
    Runners.make({
      codecFor: Schema.toCodecJson as never,
      send: ({ message }) =>
        Effect.fail(
          new ClusterError.EntityNotAssignedToRunner({ address: message.envelope.address }),
        ),
      notify: () => Effect.sync(queued),
      ping: () => Effect.void,
      onRunnerUnavailable: () => Effect.void,
    }),
  ).pipe(Layer.provide(Snowflake.layerGenerator));

/**
 * - `runner`: `wake()`, which owns the shards and runs stored work.
 * - `client`: every other call that starts the app; work it sends is stored for `wake()`.
 * - `none`: calls that never start the app (`migrate`, `cleanup`, `eventsTaken`).
 */
type Mode = "runner" | "client" | "none";

interface Settings_ {
  readonly appLayer: AppLayer;
  readonly build: AppBuild;
  readonly wakeBudgetMs: number;
  readonly backgroundMs: number;
  readonly runnerStorage: "sql" | "memory";
  readonly retention: Retention.Periods;
}

/**
 * One call into the app: its database client, its start of the app's Layer, what it recorded,
 * and its report. Nothing here outlives the call.
 */
class Invocation {
  readonly telemetry = makeTelemetry();
  readonly recorder = makeRecorder();
  /** The database client, open for the whole call (the report reads through it). */
  readonly #base = Scope.makeUnsafe();
  /** The app's Layer, closed before the report so nothing it runs writes after it. */
  readonly #app = Scope.makeUnsafe();
  #sqlite: Promise<RpcSqlite.RpcSqlite> | undefined;
  #resident: Promise<Resident> | undefined;
  #retries: Retries.Retries | undefined;
  #pagesChanged = false;
  #failure: StartFailure | null = null;
  /** The settings the start read, to tell a missing setting from an invalid one. */
  #settingsSeen: Readonly<Record<string, string>> | undefined;
  /** Entity types of the app's ClusterCron jobs. */
  readonly #crons = new Set<string>();
  /** Every entity type the running code registered (workflows, their clocks, jobs). */
  readonly #types = new Set<string>();
  #startedWorkflows: Array<string> = [];
  /** The runner has started and stored its entity types; later registrations are stored one by one. */
  #started = false;
  /** Entity requests (workflow bodies, job runs) and job scheduling running in this runner now. */
  #active = 0;
  #queued: "idle" | "sending" | "again" = "idle";
  #ended = false;
  /** The catalog refreshes this call left running behind its answers. */
  readonly #refreshes = CatalogStore.makeBackgroundRefreshes();
  #startSteps: { settingsMs?: number; layerMs?: number; tablesMs?: number } = {};

  /** Aborted when the host stops the call (`db.stopped()`): the request, the app's fibers and `wake()`'s loop give up. */
  readonly #stop = new AbortController();

  constructor(
    readonly env: AppEnv,
    readonly db: AppInvocation,
    readonly mode: Mode,
    readonly settings: Settings_,
    readonly release: () => void = () => {},
  ) {
    db.stopped().then(
      (stopped) => {
        if (stopped && !this.#ended) this.#stop.abort(new Error("The app host stopped this call"));
      },
      () => {},
    );
  }

  #client(): Promise<RpcSqlite.RpcSqlite> {
    this.#sqlite ??= Effect.runPromise(
      RpcSqlite.make({
        db: this.db,
        makeFeeder,
        onStatement: (sql, result) => {
          if (result.rowsWritten > 0 && showsOnPages(sql)) this.#pagesChanged = true;
        },
      }).pipe(Scope.provide(this.#base), Effect.provide(Reactivity.layer)),
    );
    return this.#sqlite;
  }

  /** Run an effect that needs only the database. */
  async sql<A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>): Promise<A> {
    const { client } = await this.#client();
    return Effect.runPromise(Effect.provideService(effect, SqlClient.SqlClient, client));
  }

  async #batch(
    statements: ReadonlyArray<{ readonly sql: string; readonly params?: ReadonlyArray<unknown> }>,
  ) {
    const { batch } = await this.#client();
    return Effect.runPromise(batch(statements as never));
  }

  /** Tell the host, once at a time, that work for `wake()` was stored. */
  #workQueued() {
    if (this.#ended) return;
    if (this.#queued !== "idle") {
      this.#queued = "again";
      return;
    }
    this.#queued = "sending";
    const send = (): void => {
      void this.db
        .workQueued()
        .catch(() => {})
        .finally(() => {
          if (this.#queued === "again" && !this.#ended) {
            this.#queued = "sending";
            send();
          } else this.#queued = "idle";
        });
    };
    send();
  }

  /** Effect's `Sharding`, wrapped: see {@link #layer}. */
  #wrapSharding(upstream: Sharding.Sharding["Service"], client: SqlClient.SqlClient) {
    const runner = this.mode === "runner";
    const retries = this.#retries;
    return Sharding.Sharding.of({
      ...upstream,
      registerEntity: (entity, handlers, options) => {
        if (
          Option.isSome(Context.getOption(entity.protocol.annotations, ClusterCron.CronSchedule))
        ) {
          this.#crons.add(entity.type);
        }
        const fresh = !this.#types.has(entity.type);
        this.#types.add(entity.type);
        if (!runner) return upstream.registerEntity(entity, handlers, options);
        // external: ClusterWorkflowEngine registers some entities lazily, after the runner starts.
        const stored =
          fresh && this.#started ? Effect.orDie(this.#storeType(client, entity.type)) : Effect.void;
        const own = options?.defectRetryPolicy !== undefined || retries === undefined;
        const built = Effect.flatMap(handlers, (made) =>
          Effect.map(Effect.service(Entity.CurrentAddress), (address) =>
            this.#counted(
              own
                ? (made as Record<string, unknown>)
                : retries.observe(entity.type, address.entityId, made as Record<string, unknown>),
            ),
          ),
        ) as unknown as typeof handlers;
        return Effect.andThen(
          stored,
          upstream.registerEntity(
            entity,
            built,
            own ? options : { ...options, defectRetryPolicy: retries.restartPolicy(entity.type) },
          ),
        );
      },
      registerSingleton: (name, run, options) =>
        upstream.registerSingleton(
          name,
          runner && name.startsWith("ClusterCron/") ? this.#cronStart(client, name, run) : run,
          options,
        ),
    });
  }

  /**
   * A `ClusterCron`'s start-up singleton, run only while no run of the job is stored. Effect's
   * singleton schedules a run at every runner start (for the slot after now, or a `start` for a
   * chained job), and every `wake()` starts a runner: unguarded, each would add a run beside the
   * stored chain. A run stored and not yet processed (due, running or waiting out a retry) is the
   * chain; a job with none (its first start, or a chain cut by a cancel) is scheduled.
   */
  #cronStart<E, R>(client: SqlClient.SqlClient, name: string, run: Effect.Effect<void, E, R>) {
    return Effect.suspend(() => {
      this.#active += 1;
      return client<{
        n: number;
      }>`SELECT count(*) AS n FROM cluster_messages WHERE entity_type = ${name} AND processed = 0`.pipe(
        Effect.map((rows) => Number(rows[0]?.n ?? 0)),
        Effect.catch(() => Effect.succeed(0)),
        Effect.flatMap((stored) => (stored > 0 ? Effect.void : run)),
        Effect.ensuring(
          Effect.sync(() => {
            this.#active -= 1;
          }),
        ),
      );
    });
  }

  /** An entity's handlers, each request counted while it runs, so `wake()` waits for it. */
  #counted(built: Record<string, unknown>): Record<string, unknown> {
    const counted: Record<string, unknown> = {};
    for (const [tag, handler] of Object.entries(built)) {
      counted[tag] =
        typeof handler !== "function"
          ? handler
          : (...args: Array<unknown>) => {
              const result: unknown = handler(...args);
              if (!Effect.isEffect(result)) return result;
              return Effect.suspend(() => {
                this.#active += 1;
                return Effect.ensuring(
                  result,
                  Effect.sync(() => {
                    this.#active -= 1;
                  }),
                );
              });
            };
    }
    return counted;
  }

  #storeType(client: SqlClient.SqlClient, type: string) {
    return Effect.asVoid(
      Effect.andThen(
        client.unsafe(`CREATE TABLE IF NOT EXISTS ${ENTITY_TYPES} (entity_type TEXT PRIMARY KEY)`)
          .raw,
        client`INSERT OR IGNORE INTO ${client(ENTITY_TYPES)} (entity_type) VALUES (${type})`,
      ),
    );
  }

  #layer(client: SqlClient.SqlClient) {
    const env = this.env;
    const capabilities = env.EXECUTOR;
    const runner = this.mode === "runner";
    const retries = this.#retries;
    const host = Layer.succeed(Host, {
      capabilities,
      appId: env.EXECUTOR_APP_ID,
      appUrl: env.EXECUTOR_APP_URL,
    });
    const sql = Layer.succeed(SqlClient.SqlClient, client);
    /**
     * Effect's `SqlMessageStorage`, with `unprocessedMessages` filtered (see `Retries.holds`): a
     * fresh runner delivers every unprocessed message at once, so a request waiting out a
     * recorded retry delay, and its entity's other requests, are held back and their claim
     * released with `resetAddress`. Relies on `unprocessedMessages` claiming only what it
     * returns, and on Sharding reading new work only through it. If Effect read messages another
     * way, held requests would run early (more attempts than Effect left running would make);
     * if a claim stopped being released by `resetAddress`, a held request would wait for the
     * ten-minute storage poll. `apps-next-failing` and the kill-during-retries test catch both.
     */
    const messageStorage =
      retries === undefined
        ? SqlMessageStorage.layer
        : Layer.effect(
            MessageStorage.MessageStorage,
            Effect.map(Effect.service(MessageStorage.MessageStorage), (upstream) =>
              MessageStorage.MessageStorage.of({
                ...upstream,
                unprocessedMessages: (shardIds, options) =>
                  Effect.flatMap(upstream.unprocessedMessages(shardIds, options), (messages) =>
                    Effect.gen(function* () {
                      const requests = messages.flatMap((message) =>
                        message._tag !== "IncomingRequest"
                          ? []
                          : [
                              {
                                message,
                                type: message.envelope.address.entityType,
                                id: message.envelope.address.entityId,
                                request: String(message.envelope.requestId),
                              },
                            ],
                      );
                      const holds = yield* Effect.orDie(retries.holds(requests, Date.now()));
                      const held = new Map<unknown, "here" | "later" | undefined>(
                        requests.map((request, i) => [request.message, holds[i]]),
                      );
                      if (holds.every((hold) => hold === undefined)) return messages;
                      yield* Effect.forEach(
                        requests.filter((_, i) => holds[i] === "later"),
                        ({ message }) => upstream.resetAddress(message.envelope.address),
                        { discard: true },
                      );
                      return messages.filter((message) => held.get(message) === undefined);
                    }),
                  ),
              }),
            ),
          ).pipe(Layer.provide(SqlMessageStorage.layer));
    const cluster = Sharding.layer
      .pipe(
        Layer.provideMerge(runner ? Runners.layerNoop : clientRunners(() => this.#workQueued())),
        Layer.provideMerge(messageStorage),
        Layer.provide([
          runner && this.settings.runnerStorage === "sql"
            ? Layer.orDie(SqlRunnerStorage.layer)
            : RunnerStorage.layerMemory,
          RunnerHealth.layerNoop,
        ]),
        Layer.provide(
          ShardingConfig.layerFromEnv({
            entityMessagePollInterval: Duration.minutes(10),
            // external: each stored cluster message carries its shard id, so shardsPerGroup cannot change once an app has data.
            shardsPerGroup: SHARDS_PER_GROUP,
            // external: a Sharding with no runner address owns no shards, runs no singleton and stores every message for the runner.
            ...(runner ? {} : { runnerAddress: Option.none() }),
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
              upstream.register(workflow, execute),
            ),
        }),
      ),
    ).pipe(Layer.provide(sql));
    /**
     * Effect's `Sharding`, with `registerEntity` wrapped: it records each registered entity type
     * (parking) and scheduled job, and in the runner counts each request while it runs, observes
     * its outcome for the retry record (`Retries.observe`, keyed by the handler's `requestId`),
     * and passes a `defectRetryPolicy` that continues Effect's restart backoff from that record
     * (`Retries.restartPolicy`, only where the entity sets none). `registerSingleton` guards each
     * `ClusterCron`'s start-up. Relies on handlers receiving `(payload, { requestId })` and on the
     * restart step running after the handler's own exit. If either changed, a failing job would
     * restart its backoff at every wake again; `apps-next-failing` measures it.
     */
    const sharding = Layer.effect(
      Sharding.Sharding,
      Effect.map(Effect.service(Sharding.Sharding), (upstream) =>
        this.#wrapSharding(upstream, client),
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
      this.recorder.layer.pipe(Layer.provide(Layer.mergeAll(clusterServices, sql))),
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
      Process.layer(capabilities),
      host,
      this.telemetry.layer,
      settingsOnFirstLookup,
      ErrorReporter.layer([Defects.reporter], { mergeWithExisting: true }),
      Layer.succeed(DurableClock.InMemoryThreshold, Duration.zero),
      Layer.succeed(CatalogStore.CurrentBackgroundRefreshes, this.#refreshes),
      Layer.succeed(CatalogStore.CurrentDatabase, {
        atomically: client.withTransaction,
        apart: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.updateContext(
            effect,
            (context: Context.Context<R>) =>
              Context.omit(client.transactionService)(context) as Context.Context<R>,
          ),
      }),
      Layer.succeed(CatalogStore.CurrentBuild, env.EXECUTOR_APP_BUILD),
    );
    return this.settings.appLayer.pipe(Layer.provideMerge(platform));
  }

  /** Start the app: build its Layer once for this call. Throws {@link StartFailed}. */
  start(): Promise<Resident> {
    this.#resident ??= this.#start();
    return this.#resident;
  }

  async #start(): Promise<Resident> {
    const started = Date.now();
    const { client } = await this.#client();
    const runner = this.mode === "runner";
    if (runner) {
      this.#retries = Retries.make(client);
      await this.sql(this.#retries.ensureTable);
    }
    const missingAtStart = new Set<string>();
    const exit = await Effect.runPromiseExit(
      Layer.buildWithScope(
        this.#layer(client) as Layer.Layer<unknown, unknown, never>,
        this.#app,
      ).pipe(Effect.provideService(Settings.CurrentMissing, missingAtStart)),
    );
    const built = Date.now();
    this.#startSteps.layerMs = built - started;
    if (Exit.isFailure(exit)) {
      const failure = classify(exit.cause, this.#settingsSeen, [...missingAtStart]);
      this.#failure = failure;
      this.telemetry.note(`apps: the app could not start (${failure.reason})`, {
        settings: failure.settings.join(","),
      });
      throw new StartFailed(failure);
    }
    const context = exit.value as Context.Context<HttpRouter.HttpRouter>;
    const router = Context.get(context, HttpRouter.HttpRouter);
    const handler = HttpEffect.toWebHandlerWith(context)(
      Effect.interruptible(answeredWithResponse(router.asHttpEffect())) as never,
    ) as (request: Request, context?: Context.Context<never>) => Promise<Response>;
    if (runner) {
      try {
        await this.#checkClusterTables();
        await this.#storeTypes();
        this.#started = true;
      } catch (error) {
        const failure = classify(Cause.die(error), this.#settingsSeen, []);
        this.#failure = failure;
        this.telemetry.note(`apps: the app could not start (${failure.reason})`, { settings: "" });
        throw new StartFailed(failure);
      }
      this.#startSteps.tablesMs = Date.now() - built;
      this.telemetry.note("apps: runner started", {
        ms: Date.now() - started,
        ...this.#startSteps,
      });
    }
    return { context: context as Context.Context<never>, handler };
  }

  /** Run an effect in the started app. */
  async run<A, E, R>(effect: Effect.Effect<A, E, R>): Promise<A> {
    const resident = await this.start();
    return Effect.runPromiseWith(resident.context)(effect as Effect.Effect<A, E, never>, {
      signal: this.#stop.signal,
    });
  }

  /**
   * The one place the wrapper reads Effect's own tables: the next wake comes from
   * `cluster_messages`. Check the columns it reads, so a change in a later Effect
   * fails loudly at start instead of silently losing wakes. An app that registered no
   * entity code has no wake to lose, so it reads no table.
   */
  async #checkClusterTables() {
    if (this.#types.size === 0 && this.#crons.size === 0 && this.#startedWorkflows.length === 0)
      return;
    const rows = await this.sql(
      Effect.flatMap(
        Effect.service(SqlClient.SqlClient),
        (sql) => sql<{ name: string }>`SELECT name FROM pragma_table_info('cluster_messages')`,
      ),
    );
    const columns = new Set(rows.map((row) => row.name));
    const missing = ["processed", "deliver_at"].filter((name) => !columns.has(name));
    if (missing.length > 0) {
      throw new Error(
        `apps: cluster_messages has no ${missing.join(", ")} column. This Effect version stores cluster messages differently from the ${this.settings.build.effectVersion} the runtime was built against; wakes would be lost.`,
      );
    }
  }

  /**
   * The entity types this version's code registers, kept in the app's database so that every
   * invocation (a client starts no runner) can tell parked work from due work. Replaced at every
   * runner start; a start that would record the same types writes nothing.
   */
  async #storeTypes() {
    const stored = await this.#storedTypes();
    if (
      stored !== undefined &&
      stored.size === this.#types.size &&
      [...this.#types].every((type) => stored.has(type))
    )
      return;
    if (stored === undefined && this.#types.size === 0) return;
    await this.#batch([
      { sql: `CREATE TABLE IF NOT EXISTS ${ENTITY_TYPES} (entity_type TEXT PRIMARY KEY)` },
      { sql: `DELETE FROM ${ENTITY_TYPES}` },
      ...[...this.#types].map((type) => ({
        sql: `INSERT OR IGNORE INTO ${ENTITY_TYPES} (entity_type) VALUES (?)`,
        params: [type],
      })),
    ]);
  }

  /** The entity types a previous start recorded, or `undefined` when the table is not there. */
  async #storedTypes(): Promise<Set<string> | undefined> {
    const rows = await this.sql(
      Effect.flatMap(
        Effect.service(SqlClient.SqlClient),
        (sql) => sql<{ entity_type: string }>`SELECT entity_type FROM ${sql(ENTITY_TYPES)}`,
      ).pipe(Effect.option),
    );
    return Option.isNone(rows) ? undefined : new Set(rows.value.map((row) => row.entity_type));
  }

  /** Which of the runtime's tables exist. */
  async #tables(): Promise<Set<string>> {
    const rows = await this.sql(
      Effect.flatMap(
        Effect.service(SqlClient.SqlClient),
        (sql) =>
          sql<{
            name: string;
          }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('cluster_messages', ${ENTITY_TYPES}, 'apps_retry_delays', ${Events.OUTBOX})`,
      ),
    );
    return new Set(rows.map((row) => row.name));
  }

  /**
   * Conditions on `cluster_messages` for messages of code this version has (`known`), and not
   * waiting out a failure (`notRetrying`, one `?` for now). Messages for code this version does
   * not register (after a rollback, or once a workflow or job is deleted) are parked: Effect
   * leaves them unprocessed, and they count neither as due work nor as the next wake. A later
   * version that registers the code again picks them up.
   */
  #conditions(tables: Set<string>) {
    const unknown = `SELECT entity_type FROM ${ENTITY_TYPES}`;
    // external: the workflow engine registers its clock entity whatever the code has, and a clock shares its execution's id.
    const parked = tables.has(ENTITY_TYPES)
      ? `(cluster_messages.entity_type NOT IN (${unknown}) OR (cluster_messages.entity_type LIKE 'Workflow/-/%' AND cluster_messages.entity_id IN (
        SELECT w.entity_id FROM cluster_messages w
        WHERE w.entity_type LIKE 'Workflow/%' AND w.entity_type NOT LIKE 'Workflow/-/%' AND w.entity_type NOT IN (${unknown}))))`
      : undefined;
    const retrying = tables.has("apps_retry_delays");
    return {
      parked,
      known: parked === undefined ? "" : `AND NOT ${parked}`,
      notRetrying: retrying ? `AND NOT ${Retries.retryingWhere}` : "",
      retrying,
    };
  }

  /** Unprocessed messages already due, for code this version has: being run now, or about to be. */
  async #overdue(): Promise<number> {
    const tables = await this.#tables();
    if (!tables.has("cluster_messages")) return 0;
    const where = this.#conditions(tables);
    const now = Date.now();
    const results = await this.#batch([
      {
        sql: `SELECT count(*) AS v FROM cluster_messages WHERE processed = 0 AND (deliver_at IS NULL OR deliver_at <= ?) ${where.known} ${where.notRetrying}`,
        params: where.retrying ? [now, now] : [now],
      },
    ]);
    return cell(results, 0) ?? 0;
  }

  /** When `wake()` is next due, and the runs parked for code this version does not have. */
  async #status(tables: Set<string>): Promise<{ next: number | null; parked: Array<ParkedRuns> }> {
    if (!tables.has("cluster_messages"))
      return { next: this.#crons.size > 0 ? Date.now() : null, parked: [] };
    const where = this.#conditions(tables);
    const now = Date.now();
    const retryParams = where.retrying ? [now] : [];
    const statements = [
      {
        sql: `SELECT min(deliver_at) AS v FROM cluster_messages WHERE processed = 0 AND deliver_at IS NOT NULL ${where.known} ${where.notRetrying}`,
        params: retryParams,
      },
      {
        sql: `SELECT count(*) AS v FROM cluster_messages WHERE processed = 0 AND deliver_at IS NULL ${where.known} ${where.notRetrying}`,
        params: retryParams,
      },
      ...(where.retrying ? [{ sql: Retries.nextRetryQuery, params: [now] }] : []),
      {
        sql: `SELECT count(DISTINCT entity_type) AS v FROM cluster_messages WHERE processed = 0 AND entity_type IN (SELECT value FROM json_each(?))`,
        params: [JSON.stringify([...this.#crons])],
      },
      ...(where.parked === undefined
        ? []
        : [
            {
              sql: `WITH parked AS (SELECT entity_type, entity_id, tag FROM cluster_messages WHERE processed = 0 AND ${where.parked})
          SELECT entity_type, entity_id, tag FROM parked WHERE entity_type NOT LIKE 'Workflow/-/%'
          UNION ALL
          SELECT DISTINCT w.entity_type, p.entity_id, p.tag FROM parked p JOIN cluster_messages w
            ON w.entity_id = p.entity_id AND w.entity_type LIKE 'Workflow/%' AND w.entity_type NOT LIKE 'Workflow/-/%'
          WHERE p.entity_type LIKE 'Workflow/-/%'`,
            },
          ]),
    ];
    const results = await this.#batch(statements);
    const due = cell(results, 0);
    const pending = cell(results, 1) ?? 0;
    const retry = where.retrying ? cell(results, 2) : null;
    // external: a ClusterCron is scheduled only by a runner's start, so a job this call registered with no run stored (a chain a cancel cut) needs `wake()` now.
    const scheduled = cell(results, where.retrying ? 3 : 2) ?? 0;
    const unscheduled = scheduled < this.#crons.size ? now : null;
    const next = [due, retry, pending > 0 ? now : null, unscheduled].reduce<number | null>(
      (earliest, at) => (at === null ? earliest : earliest === null ? at : Math.min(earliest, at)),
      null,
    );
    const rows = where.parked === undefined ? [] : (results[results.length - 1]?.rows ?? []);
    const runs = new Map<string, Set<string> | number>();
    for (const [entityType, entityId, tag] of rows as ReadonlyArray<ReadonlyArray<unknown>>) {
      const type = String(entityType);
      if (type.startsWith("ClusterCron/")) {
        const count = runs.get(type);
        runs.set(type, (typeof count === "number" ? count : 0) + (tag === "run" ? 1 : 0));
      } else {
        const ids = runs.get(type);
        const set = ids instanceof Set ? ids : new Set<string>();
        set.add(String(entityId));
        runs.set(type, set);
      }
    }
    const parked = [...runs]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([type, value]): ParkedRuns => ({
        kind: type.startsWith("ClusterCron/")
          ? "scheduled-job"
          : type.startsWith("Workflow/")
            ? "workflow"
            : "entity",
        name: type.replace(/^(ClusterCron|Workflow)\//u, ""),
        runs: typeof value === "number" ? value : value.size,
      }));
    return { next, parked };
  }

  /**
   * The outbox's events the host has not taken, after deleting those it had not taken within the
   * store's event retention of their write (a row from before `written_at` existed starts counting
   * now), and adding the outbox's later columns to a table made before them.
   */
  async #events(tables: Set<string>): Promise<{
    events: Array<EmittedEvent>;
    dropped: { count: number; oldestAt: number } | undefined;
  }> {
    if (!tables.has(Events.OUTBOX)) return { events: [], dropped: undefined };
    const columns = await this.sql(
      Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
        sql.unsafe<{ name: string }>(`PRAGMA table_info(${Events.OUTBOX})`),
      ),
    );
    const added = Events.LATER_COLUMNS.filter(
      (column) => !columns.some((existing) => column.startsWith(`${existing.name} `)),
    );
    const now = Date.now();
    const before = now - EVENT_RETENTION_MS;
    const results = await this.#batch([
      ...added.map((column) => ({ sql: `ALTER TABLE ${Events.OUTBOX} ADD COLUMN ${column}` })),
      { sql: `UPDATE ${Events.OUTBOX} SET written_at = ? WHERE written_at IS NULL`, params: [now] },
      {
        sql: `SELECT count(*) AS count, min(written_at) AS oldest FROM ${Events.OUTBOX} WHERE written_at < ?`,
        params: [before],
      },
      { sql: `DELETE FROM ${Events.OUTBOX} WHERE written_at < ?`, params: [before] },
      {
        sql: `SELECT seq, name, event_id, occurred_at, data, member, build, account FROM ${Events.OUTBOX} ORDER BY seq LIMIT ?`,
        params: [EVENTS_PER_ANSWER],
      },
    ]);
    const expired = results[added.length + 1]?.rows[0];
    const count = Number(expired?.[0] ?? 0);
    const oldest = expired?.[1];
    const events = (results[results.length - 1]?.rows ?? []).map(
      ([seq, name, id, occurredAt, data, member, build, account]): EmittedEvent => ({
        seq: Number(seq),
        build: build === null || build === undefined ? null : String(build),
        name: String(name),
        id: String(id),
        occurredAt: Number(occurredAt),
        data: JSON.parse(String(data)) as unknown,
        member: member === null || member === undefined ? null : String(member),
        account: account === null || account === undefined ? null : String(account),
      }),
    );
    return {
      events,
      dropped:
        count === 0 || oldest === null || oldest === undefined
          ? undefined
          : { count, oldestAt: Number(oldest) },
    };
  }

  async eventsTaken(through: number) {
    const tables = await this.#tables();
    if (tables.has(Events.OUTBOX))
      await this.#batch([
        { sql: `DELETE FROM ${Events.OUTBOX} WHERE seq <= ?`, params: [through] },
      ]);
  }

  /** Everything recorded in this call. */
  #drain(): TelemetryBatch | null {
    const telemetry = this.telemetry.take();
    const records = this.recorder.take();
    if (telemetry === undefined && records === undefined) return null;
    return {
      spans: telemetry?.spans ?? [],
      logs: telemetry?.logs ?? [],
      runs: records?.runs ?? [],
      steps: records?.steps ?? [],
      dropped: (telemetry?.dropped ?? 0) + (records?.dropped ?? 0),
    };
  }

  /**
   * `wake()`'s work: read stored work until nothing due is left and what runs has ended or
   * suspended, or the budget is spent; then settle cancelled runs and prune ended ones.
   */
  async drain() {
    const poll = Effect.flatMap(
      Effect.service(Sharding.Sharding),
      (sharding) => sharding.pollStorage,
    );
    const stopAt = Date.now() + this.settings.wakeBudgetMs;
    await this.run(poll);
    // external: a storage read loads only messages already due when it runs, so read again until nothing due is left.
    while (Date.now() < stopAt && !this.#stop.signal.aborted) {
      await sleep(WAKE_POLL_MS);
      await this.telemetry.relieve(this.env.EXECUTOR?.telemetry).catch((cause: unknown) => {
        console.error("apps: telemetry export failed", cause);
      });
      const overdue = await this.#overdue();
      if (overdue === 0 && this.#active === 0) break;
      if (overdue > 0) await this.run(poll);
    }
    if (Date.now() >= stopAt)
      this.telemetry.note("apps: wake stopped at its budget", {
        budgetMs: this.settings.wakeBudgetMs,
        running: this.#active,
      });
    await this.run(this.recorder.reconcile);
    await this.run(
      Retention.prune(this.settings.retention).pipe(
        Effect.tap(({ scheduled, workflows, removed }) =>
          scheduled + workflows === 0
            ? Effect.void
            : Effect.sync(() => {
                this.recorder.stateCleared(removed);
                this.telemetry.note("apps: pruned ended runs", { scheduled, workflows });
              }),
        ),
        Effect.catchCause((cause) =>
          Effect.sync(() =>
            this.telemetry.note("apps: pruning failed", { cause: Cause.pretty(cause) }),
          ),
        ),
      ),
    );
  }

  /** `migrate()`: the app's `migrations/`, each in its own transaction. */
  async migrate(): Promise<MigrateResult> {
    const migrations = this.settings.build.migrations;
    const applied = await this.sql(
      Migrator.make({})({
        loader: Migrator.fromRecord(migrations),
        table: MIGRATIONS_TABLE,
      }).pipe(Effect.mapError((error) => new Error(causeChain(error)))),
    );
    const known = new Set(
      Object.keys(migrations).map((key) => Number.parseInt(key.split("_")[0] ?? "", 10)),
    );
    const rows = await this.sql(
      Effect.flatMap(
        Effect.service(SqlClient.SqlClient),
        (sql) =>
          sql<{
            migration_id: number;
            name: string;
          }>`SELECT migration_id, name FROM ${sql(MIGRATIONS_TABLE)} ORDER BY migration_id`,
      ),
    );
    const unknown = rows
      .filter((row) => !known.has(Number(row.migration_id)))
      .map((row) => [Number(row.migration_id), row.name] as const);
    return { applied: applied.map(([id, name]) => [id, name] as const), unknown };
  }

  /** `cleanup()`: retention alone, starting none of the app's code. */
  async cleanup() {
    const { client } = await this.#client();
    const storage = SqlMessageStorage.layer.pipe(
      Layer.provide([
        Digest.layerWebCrypto,
        ShardingConfig.layer({ shardsPerGroup: SHARDS_PER_GROUP }),
      ]),
      Layer.provideMerge(Layer.succeed(SqlClient.SqlClient, client)),
    );
    const until = Date.now() + CLEANUP_MS;
    const retention = this.settings.retention;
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
            this.telemetry.note("apps: cleanup failed", { cause: Cause.pretty(cause) });
            return { scheduled: 0, workflows: 0 };
          }),
        ),
      ),
    );
    this.telemetry.note("apps: cleanup", pruned);
  }

  /** One HTTP request into the started app. */
  async handle(request: Request): Promise<Response> {
    const slot: Defects.DefectSlot = { first: undefined };
    let response: Response;
    try {
      const resident = await this.start();
      const missingHere = new Set<string>();
      const deadline = firstResponseBy(request);
      const cut = deadline === undefined ? undefined : new AbortController();
      const timer =
        cut === undefined || deadline === undefined
          ? undefined
          : setTimeout(
              () => {
                this.telemetry.note("apps: a request was cut off at its first-response deadline", {
                  url: request.url,
                });
                cut.abort(new Error("The host answered the caller at its first-response deadline"));
              },
              Math.max(0, deadline - Date.now()),
            );
      const checked = asDeclared(request);
      const answered = await resident
        .handler(
          new Request(checked, {
            signal: AbortSignal.any(
              cut === undefined
                ? [checked.signal, this.#stop.signal]
                : [checked.signal, this.#stop.signal, cut.signal],
            ),
          }),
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
      if (cause instanceof StartFailed) return failureResponse(forCaller(request, cause.failure));
      throw cause;
    }
    const until = firstResponseBy(request);
    return Defects.withRedactedFailure(
      request,
      await Defects.withReason(request, response, until, slot),
      until,
      slot,
    );
  }

  /**
   * End the call: wait (bounded) for catalog refreshes it left running and stop those that take
   * longer, close the app, report what is stored and recorded, close the database client, and let
   * go of `db`.
   */
  async finish(answered: boolean): Promise<void> {
    if (this.#ended) return;
    // external: a catalog refreshed after its listing answered runs in a detached fiber, so the call waits for it before it closes what that fiber uses.
    if (this.#refreshes.count > 0) {
      const waitMs = answered
        ? this.settings.backgroundMs
        : Math.min(
            this.settings.backgroundMs,
            Duration.toMillis(CatalogStore.longestRefreshBeforeAnswer),
          );
      const settled = await within(
        waitMs,
        Effect.runPromise(CatalogStore.settledRefreshes(this.#refreshes)).then(() => true),
      );
      if (settled === undefined) {
        this.telemetry.note("apps: a catalog refresh took too long and was stopped", { waitMs });
        await within(CLOSE_MS, Effect.runPromise(CatalogStore.stopRefreshes(this.#refreshes)));
      }
    }
    await closeWithin(this.#app, this.mode === "runner" ? WAKE_STOP_MS : CLOSE_MS, Exit.void);
    let report: CallReport;
    try {
      const tables = await this.#tables();
      const { next, parked } = await this.#status(tables);
      const { events, dropped } = await this.#events(tables);
      report = {
        nextWakeAt: next,
        pagesChanged: this.#pagesChanged,
        status: { failure: this.#failure, parked, build: this.env.EXECUTOR_APP_BUILD ?? null },
        batch: this.#drain(),
        ...(events.length === 0 ? {} : { events }),
        ...(dropped === undefined ? {} : { eventsDropped: dropped }),
      };
    } catch (cause) {
      // external: a report the host never gets loses the app's next wake, so one that could not read the database asks to be woken soon to read it again.
      console.error("apps: could not read the app's database for the report", cause);
      this.telemetry.note("apps: the report could not read the database", {
        error: String(cause),
      });
      report = {
        nextWakeAt: Date.now() + 30_000,
        pagesChanged: this.#pagesChanged,
        status: { failure: this.#failure, parked: [], build: this.env.EXECUTOR_APP_BUILD ?? null },
        batch: this.#drain(),
      };
    }
    this.#ended = true;
    await this.db.report(report).catch((cause: unknown) => {
      console.error("apps: could not report to the host", cause);
    });
    await closeWithin(this.#base, CLOSE_MS, Exit.void);
    this.release();
  }
}

/**
 * The bundle's default export, the stateless `WorkerEntrypoint` the host loads. The build step
 * calls this in the bundle's entry (see `entrySource`); authors never do.
 */
export const makeEntrypoint = (
  appLayer: AppLayer,
  build: AppBuild,
  options: RuntimeOptions = {},
): EntrypointClass => {
  installRedirectGuard(heldSecrets);
  const settings: Settings_ = {
    appLayer,
    build,
    wakeBudgetMs: options.wakeBudgetMs ?? 25_000,
    backgroundMs: options.backgroundMs ?? Duration.toMillis(CatalogStore.longestRefresh),
    runnerStorage: options.runnerStorage ?? "sql",
    retention: { ...Retention.defaultPeriods, ...options.retention },
  };

  return class Entrypoint extends WorkerEntrypoint<AppEnv> implements AppEntrypoint {
    constructor(ctx: ExecutionContext, env: AppEnv) {
      super(ctx, env);
      Events.emittingBuild.current = env.EXECUTOR_APP_BUILD ?? null;
    }

    /** One invocation that ends before the method returns. */
    async #call<A>(db: AppInvocation, mode: Mode, f: (call: Invocation) => Promise<A>): Promise<A> {
      const call = new Invocation(this.env, db, mode, settings);
      try {
        return await f(call);
      } finally {
        await call.finish(false);
      }
    }

    describe(): Promise<AppDescription> {
      return describeApp(appLayer, build);
    }

    async build(): Promise<string | null> {
      return this.env.EXECUTOR_APP_BUILD ?? null;
    }

    /**
     * The request's invocation outlives the method: it holds a `dup()` of `db` until the body has
     * been sent (or the client went away) and the report is out.
     */
    async serve(request: Request, db: AppInvocation): Promise<Response> {
      const held = db.dup();
      const call = new Invocation(this.env, held, "client", settings, () => held[Symbol.dispose]());
      let response: Response;
      try {
        response = await call.handle(request);
      } catch (cause) {
        this.ctx.waitUntil(call.finish(true));
        throw cause;
      }
      if (response.body === null) {
        this.ctx.waitUntil(call.finish(true));
        return response;
      }
      // external: pipeTo settles once the body has been sent or the client went away, even when the reader stops at a known length.
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      this.ctx.waitUntil(
        response.body.pipeTo(writable).then(
          () => call.finish(true),
          () => call.finish(true),
        ),
      );
      return new Response(readable, response);
    }

    async wake(db: AppInvocation): Promise<void> {
      await this.#call(db, "runner", async (call) => {
        try {
          await call.start();
        } catch (cause) {
          if (cause instanceof StartFailed) return;
          throw cause;
        }
        await call.drain();
      });
    }

    cleanup(db: AppInvocation): Promise<void> {
      return this.#call(db, "none", (call) => call.cleanup());
    }

    eventsTaken(through: number, db: AppInvocation): Promise<void> {
      return this.#call(db, "none", (call) => call.eventsTaken(through));
    }

    migrate(db: AppInvocation): Promise<MigrateResult> {
      return this.#call(db, "none", (call) => call.migrate());
    }

    cancelRun(run: RunRef, db: AppInvocation): Promise<Result<RunControlResult>> {
      return this.#call(db, "client", (call) => call.run(call.recorder.cancel(run)));
    }

    rerunRun(run: RunRef, db: AppInvocation): Promise<Result<RunControlResult>> {
      return this.#call(db, "client", (call) => call.run(call.recorder.rerun(run)));
    }

    runJob(job: { readonly name: string }, db: AppInvocation): Promise<Result<RunControlResult>> {
      return this.#call(db, "client", (call) => call.run(call.recorder.runJob(job.name)));
    }

    accountEvent(event: AccountEvent, db: AppInvocation): Promise<AccountEventResult> {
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
      return this.#call(db, "client", async (call) => {
        const profile =
          event.kind === "linked"
            ? await call.run(traced(Accounts.runCheck(event.account)))
            : undefined;
        const externalId =
          profile?.status === "ok"
            ? (profile.info["externalId"] ?? null)
            : event.account.externalId;
        const exit = await call.run(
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
        const answer: AccountEventResult = Exit.isSuccess(exit)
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

    checkAccount(
      account: AccountRef,
      db: AppInvocation,
      call?: HostCall,
    ): Promise<Result<AccountProfile>> {
      return this.#call(db, "client", async (invocation) => ({
        ok: true as const,
        value: await invocation.run(hostCall(call?.invocation, Accounts.runCheck(account))),
      }));
    }

    checkCredential(
      account: AccountRef,
      credential: AccountCredential,
      db: AppInvocation,
      call?: HostCall,
    ): Promise<Result<AccountProfile>> {
      return this.#call(db, "client", async (invocation) => ({
        ok: true as const,
        value: await invocation.run(
          hostCall(call?.invocation, Accounts.runCheck(account, credential)),
        ),
      }));
    }

    check(
      input: { readonly setting: string },
      db: AppInvocation,
      call?: HostCall,
    ): Promise<Result<CheckResult>> {
      return this.#call(db, "client", async (invocation) => ({
        ok: true as const,
        value: await invocation.run(hostCall(call?.invocation, Settings.runCheck(input.setting))),
      }));
    }
  };
};

export { entrySource, type EntryOptions } from "./entry.ts";
