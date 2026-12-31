/**
 * The contract between Executor's app host and an app built with `apps`.
 *
 * Plain TypeScript only: no Effect type crosses it, because the app and the
 * platform each run their own copy of Effect. Values that cross are structured
 * clone data, `Request`/`Response`/`ReadableStream`, or RPC stubs.
 *
 * How an app is loaded:
 *
 * - The app's bundle is loaded with Worker Loader. Its main module's default
 *   export is a stateless `WorkerEntrypoint` ({@link AppEntrypoint}). No app
 *   code runs in a Durable Object: every call is one invocation of the
 *   entrypoint, which builds the app from its database and ends with the call.
 * - The app's database is a trusted, host-owned Durable Object (the host's
 *   `AppDatabase`, in its object's facet `"app"`). Every call that needs it
 *   takes a per-invocation {@link AppInvocation} (an RPC stub of the host's
 *   bridge) as an argument: SQL ({@link AppSql}), and where the invocation
 *   reports ({@link CallReport}).
 * - The Worker Loader `env` carries {@link AppEnv}: the capability object
 *   ({@link HostCapabilities}, usually an RPC stub) and a few plain values.
 * - Background work (workflows, scheduled jobs) runs only inside
 *   {@link AppEntrypoint.wake}, which the host calls from its own alarm, one at
 *   a time. Every other call stores the work it starts and says in its report
 *   when `wake()` is next due ({@link CallReport.nextWakeAt}); the host keeps
 *   one alarm at the earliest.
 */

/** Bumped on any incompatible change. An app reports the version it was built with. */
export const CONTRACT_VERSION = 2 as const;
export type ContractVersion = typeof CONTRACT_VERSION;

/**
 * The request header that carries the caller's identity, as JSON
 * ({@link CallerIdentity}). The host sets it on requests it forwards and
 * removes it from every request that arrives from outside.
 */
export const IDENTITY_HEADER = "x-executor-identity" as const;

/**
 * The request header that says how a call reached the app, as JSON
 * ({@link CallContext}). Like {@link IDENTITY_HEADER}, only the host writes
 * it, at the one place it calls into the app, after deleting any header of
 * that name from the incoming request. The host also writes a W3C
 * `traceparent` there, so the app's spans join the trace of the host's record
 * of the call; Effect's HTTP server continues it with no app code.
 */
export const CALL_HEADER = "x-executor-call" as const;

export interface CallContext {
  /** The host's id for this call: the key of its record. */
  readonly invocation: string;
  /**
   * How the call came: `call` or `execute` (an agent through the gateway's tool of that name), `agent`
   * (the gateway, by another way), `request` (a signed-in caller at the app's address), `public`,
   * `internal` (Executor itself, such as listing tools at deploy).
   */
  readonly via: string;
  /** The gateway's reference for the call (`call_…`), where it has one. */
  readonly reference: string | null;
  /**
   * What the call is, decided by the host from who made it, never from the request's own headers:
   * from the gateway, `tool` or `mcp` (its own MCP client wrote the routing headers) or `internal`;
   * from the app's address, always `request`.
   */
  readonly kind: "tool" | "mcp" | "request" | "internal";
  /** The tool's name, the MCP method, or the request's method and path. */
  readonly name: string;
  /** The approval request (`apr_…`) a tool call runs under, when a person approved it first. */
  readonly approval?: string | null | undefined;
  /** The build whose tools the gateway checked this call against; the app host runs it only on that build. */
  readonly build?: string | undefined;
  /**
   * When the app host stops waiting for this request's first response header (epoch milliseconds).
   * A handler that has not begun its response by then is interrupted; the host answers 504 itself.
   */
  readonly firstResponseBy?: number | undefined;
  /**
   * Set by a host that keeps a listing's `io.executor/unavailable` marker tools out of the
   * stored tools and says them in search. On a listing without it, a part that fails fails the
   * whole listing, so a host that does not read markers never stores one as a tool.
   */
  readonly readsUnavailableParts?: boolean | undefined;
  /**
   * The revision of the tool's definition Executor listed, from its `io.executor/revision`, on
   * a tool call. A part whose tool now has another revision refuses the call.
   */
  readonly revision?: string | undefined;
  /**
   * The client session a tool call or forwarded MCP method (`kind` `tool` or `mcp`) comes from, as
   * an opaque name the gateway derives from the caller and its MCP session. A part keeps a remote
   * server's session between requests only under it, so two client sessions, or two members, never
   * share one. Absent on requests without one.
   */
  readonly callerSession?: string | undefined;
}

/**
 * A SQL value as it crosses RPC: SQLite's own types. A blob arrives as a `Uint8Array` (or an
 * `ArrayBuffer`, which a reader turns into one).
 */
export type SqlValue = string | number | null | Uint8Array | ArrayBuffer;

/** One statement and its bindings. `sql` may hold several statements (a `.sql` migration). */
export interface SqlStatement {
  readonly sql: string;
  readonly params?: ReadonlyArray<SqlValue> | undefined;
}

/** What one statement returned, as SQLite counted it. */
export interface SqlRowResult {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<SqlValue>>;
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

/** Why a statement failed, as plain data. */
export interface SqlFailure {
  readonly name: string;
  readonly message: string;
}

/**
 * The next step of an interactive transaction, pulled by the database from the app
 * ({@link SqlTxnFeeder}). Raw `BEGIN`, `SAVEPOINT`, `COMMIT` and `ROLLBACK` statements are
 * refused by Durable Object SQLite; these commands are how a transaction is controlled.
 *
 * - `exec`, `batch`: run statements in the transaction; the outcome comes with the next pull.
 * - `savepoint`: open a nested level. `release` ends it, keeping its writes in its parent;
 *   `rollbackTo` ends it, undoing its writes.
 * - `commit`: end the transaction, keeping every write. `rollback`: end it, undoing every write.
 *   Either may come at any depth: open levels end with it.
 */
export type SqlTxnCommand =
  | { readonly op: "exec"; readonly statement: SqlStatement }
  | { readonly op: "batch"; readonly statements: ReadonlyArray<SqlStatement> }
  | { readonly op: "savepoint" }
  | { readonly op: "release" }
  | { readonly op: "rollbackTo" }
  | { readonly op: "commit" }
  | { readonly op: "rollback" };

/**
 * The outcome of the previous command. A failed statement does not end the transaction: the
 * app decides (Effect rolls back to its savepoint, or the whole transaction).
 */
export type SqlTxnOutcome =
  | { readonly ok: true; readonly value: SqlRowResult | ReadonlyArray<SqlRowResult> | null }
  | { readonly ok: false; readonly error: SqlFailure };

/**
 * The app's side of an interactive transaction, as an RPC stub. The database calls `next` with
 * the outcome of the previous command (`null` first) and runs the command it returns. A feeder
 * that throws, or is slow past the host's limit, rolls the transaction back.
 */
export interface SqlTxnFeeder {
  next(previous: SqlTxnOutcome | null): Promise<SqlTxnCommand>;
}

/**
 * The app's own SQLite database. A statement's failure rejects with its message; a `batch`
 * runs every statement or none. The host bounds what one statement or batch returns (rows,
 * bytes, statements in a batch) and fails it, rather than return part of it, past those bounds.
 * A transaction is bounded too: by the time between commands, its whole lifetime, and how many
 * savepoints are open at once.
 */
export interface AppSql {
  exec(statement: SqlStatement): Promise<SqlRowResult>;
  /** The statements in order, in one transaction: all of them, or none when one fails. */
  batch(statements: ReadonlyArray<SqlStatement>): Promise<ReadonlyArray<SqlRowResult>>;
  /**
   * An interactive transaction, driven by `feeder` (pull-based: the database asks for each
   * command, so it never waits on a call the app makes while the transaction holds it). Resolves
   * once the transaction has ended: `committed`, or `rolledBack` on a `rollback` command. While
   * it is open, a call to `exec`, `batch` or `readOnly` on the same `AppSql` is refused at once
   * (it would wait on the transaction forever): run those through the feeder.
   */
  transact(feeder: SqlTxnFeeder): Promise<"committed" | "rolledBack">;
  /**
   * One statement inside a transaction that is always rolled back, bounded by the request's
   * limits; a write is refused (and undone). Executor's query over the app's database.
   */
  readOnly(request: QueryRequest): Promise<Result<QueryResult>>;
  /** SQLite's page count times its page size: no table is read. */
  databaseSize(): Promise<number>;
}

/**
 * The per-invocation link the host passes to each {@link AppEntrypoint} method that needs the
 * database: an RPC stub of the host's bridge to the app's `AppDatabase`. It lives as long as the
 * call; work that goes on after the method returns (a streamed body, the report) holds a
 * `dup()` of it and disposes that when done.
 *
 * The host ends the invocation once the app has reported (or a limit passed): any transaction
 * still open is rolled back then. A host that stops the call first says so through `stopped()`.
 */
export interface AppInvocation extends AppSql {
  /**
   * The invocation's report, sent once, last: after it the app makes no more calls on this
   * invocation. For `serve`, it may come after the method returned and after the body ended
   * (work the request started in the background finishes first).
   */
  report(report: CallReport): Promise<void>;
  /**
   * The invocation stored work for `wake()` that is due now, and the host should not wait for
   * the report to run it (a call that waits on that work's answer, or a stream that stays open).
   * The host runs `wake()` soon, even while this call is open.
   */
  workQueued(): Promise<void>;
  /**
   * Settles once, when the host is done with the invocation: `true` when the host stopped the call
   * before it ended (the app was deployed again or removed, the call was stopped, or its caller
   * went away), and the app should give up the call's work at once; `false` when the invocation
   * ended normally. Pending for as long as the call runs.
   */
  stopped(): Promise<boolean>;
  /** The RPC stub's own: another reference to the same bridge, which outlives the call. */
  dup(): AppInvocation;
  [Symbol.dispose](): void;
}

/**
 * The bundle's default export, a stateless `WorkerEntrypoint`. Every method is one invocation:
 * it builds the app from its database, runs, reports to `db` and ends. Nothing in memory carries
 * from one invocation to the next.
 *
 * `db` comes after the call's own arguments; an optional {@link HostCall} comes last.
 */
export interface AppEntrypoint {
  /**
   * What the app declares in code. Called at deploy, before `migrate()`.
   * Needs no settings, no accounts and no database.
   */
  describe(): Promise<AppDescription>;
  /**
   * Every HTTP request for the app: `/mcp`, its routes, the page's API.
   * Streams both ways. The caller, if any, is in {@link IDENTITY_HEADER}. (A `WorkerEntrypoint`'s
   * own `fetch` takes no other argument, so requests come here.)
   */
  serve(request: Request, db: AppInvocation): Promise<Response>;
  /**
   * Background work is due (the host's alarm fired). The only call that runs a runner: it runs
   * everything due, waits for what it started to finish or suspend (up to a bound), prunes ended
   * runs, and reports. The host runs at most one at a time, and calls it once when a build
   * becomes active: a runner's start is what schedules the app's jobs.
   */
  wake(db: AppInvocation): Promise<void>;
  /**
   * The platform's own cleanup and nothing else: removes ended runs past their retention from
   * the app's database, as {@link wake} does, but starts none of the app's code and runs no due
   * work, so it adds no data. It keeps removing until nothing is left to remove or a few seconds
   * have passed. The host calls it while the app's database is full.
   */
  cleanup(db: AppInvocation): Promise<void>;
  /** The build this copy was loaded with (`EXECUTOR_APP_BUILD`), or `null` when it was given none. */
  build(): Promise<string | null>;
  /**
   * The host recorded the app's events up to and including `through` (a `seq` from
   * {@link CallReport.events}): the app forgets them.
   */
  eventsTaken(through: number, db: AppInvocation): Promise<void>;
  /** Run the app's `migrations/`. Called at deploy, after `describe()`, before the version takes traffic. */
  migrate(db: AppInvocation): Promise<MigrateResult>;
  /**
   * An account was linked, or is about to be unlinked. Runs the app's hooks. For a `linked` event
   * the app first runs the account's check (see `checkAccount`), gives the hook the external id
   * it returned, and returns the check's answer with the result.
   */
  accountEvent(event: AccountEvent, db: AppInvocation): Promise<AccountEventResult>;
  /**
   * Run the provider's check of one linked account, inside the app, bounded to 10 s. The host
   * stores the answer as display text and never makes the check's requests itself.
   */
  checkAccount(
    account: AccountRef,
    db: AppInvocation,
    call?: HostCall,
  ): Promise<Result<AccountProfile>>;
  /**
   * Run the provider's check on a credential not yet linked, as `checkAccount` does, before the
   * host saves it. The account's token is the one given; nothing is asked of the host.
   */
  checkCredential(
    account: AccountRef,
    credential: AccountCredential,
    db: AppInvocation,
    call?: HostCall,
  ): Promise<Result<AccountProfile>>;
  /** Run the app's own check of a setting it declared with a check. */
  check(
    input: { readonly setting: string },
    db: AppInvocation,
    call?: HostCall,
  ): Promise<Result<CheckResult>>;
  /**
   * Cancel a run: a workflow is interrupted (Effect's `WorkflowEngine.interrupt`, delivered by the
   * next `wake()`); a scheduled job's slot is forgotten, so it stops retrying.
   */
  cancelRun(run: RunRef, db: AppInvocation): Promise<Result<RunControlResult>>;
  /**
   * Run again from the start. A workflow is forgotten by the engine and stored afresh with the
   * payload it was first started with, so steps that had succeeded run again. A scheduled job runs
   * now (see {@link runJob}).
   */
  rerunRun(run: RunRef, db: AppInvocation): Promise<Result<RunControlResult>>;
  /** Run a scheduled job now, outside its schedule. Its schedule is unchanged. */
  runJob(job: { readonly name: string }, db: AppInvocation): Promise<Result<RunControlResult>>;
}

/** One run: a workflow execution, or one slot of a scheduled job. */
export type RunRef =
  | { readonly kind: "workflow"; readonly workflow: string; readonly executionId: string }
  /** `slot` is the slot's time as an ISO string, as the job's runs carry it. */
  | { readonly kind: "scheduled"; readonly job: string; readonly slot: string };

export interface RunControlResult {
  /** The run that now stands for the request: for `runJob`, the new slot. */
  readonly run: RunRef;
  /** What the app did: `cancelled`, `restarted`, `started`. */
  readonly action: "cancelled" | "restarted" | "started";
}

export interface QueryRequest {
  /** One SQL statement. Writes are rolled back; a second statement is refused. */
  readonly sql: string;
  readonly params?: ReadonlyArray<string | number | null> | undefined;
  /** Stop after this many rows. */
  readonly maxRows: number;
  /** Stop once the rows read so far encode to more than this many bytes of JSON. */
  readonly maxBytes: number;
  /** Cut any one string value to this many characters. */
  readonly maxCellChars: number;
}

export interface QueryResult {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<unknown>>;
  /** A limit stopped the read before the last row. */
  readonly truncated: boolean;
  /** As SQLite counted them, for the rows read before stopping. */
  readonly rowsRead: number;
}

/** What the host learns of the app's stored state at the end of every invocation. */
export interface AppStatus {
  /**
   * Set when the app's code could not start (its Layer failed to build) in this invocation.
   * Nothing runs until the cause is fixed; the next call tries again (after a missing setting has
   * been set, say). `null` when it started, or when the call needed no start (`migrate`, `cleanup`).
   */
  readonly failure: StartFailure | null;
  /**
   * Stored runs for code this version does not have (a workflow or scheduled
   * job removed, or rolled back past), by workflow or job: kept, not due, and
   * not woken for. A later version that registers that code again picks them
   * up. Empty when there are none.
   */
  readonly parked: ReadonlyArray<ParkedRuns>;
  /**
   * The build this copy was loaded for ({@link AppEnv.EXECUTOR_APP_BUILD}), as the host gave it,
   * or `null` when the host gave none. The runtime only reports it: the host compares it with the
   * build it meant to load.
   */
  readonly build: string | null;
}

/** Runs of one workflow or scheduled job that this version does not have. */
export interface ParkedRuns {
  /** `entity`: an entity type that is neither (an app's own `Entity`). */
  readonly kind: "workflow" | "scheduled-job" | "entity";
  /** The workflow's name, the job's name, or the entity type. */
  readonly name: string;
  /** Workflow executions, scheduled slots, or entities waiting. */
  readonly runs: number;
}

/** Why the app could not start. */
export interface StartFailure {
  /**
   * - `missing-setting`: the app read a setting or secret that has no value
   *   (`settings` names it). Not a crash: the app is waiting for setup.
   * - `invalid-setting`: a setting has a value the app could not read.
   * - `start-failed`: anything else; `message` has the app's own error.
   */
  readonly reason: "missing-setting" | "invalid-setting" | "start-failed";
  /** The failure's text, for a person or an agent to act on. */
  readonly message: string;
  /** The settings involved, by name, for `missing-setting` and `invalid-setting`. */
  readonly settings: ReadonlyArray<string>;
  /** Epoch milliseconds of the attempt. */
  readonly at: number;
}

/**
 * The header on the app's 503 reply when it cannot start; its value is the
 * `StartFailure.reason`. The body is JSON: {@link StartFailureBody}.
 */
export const START_FAILURE_HEADER = "x-executor-start-failure" as const;

export interface StartFailureBody {
  readonly error: "app_not_started";
  readonly failure: StartFailure;
  /** One sentence on what would fix it. */
  readonly hint: string;
}

/**
 * What an invocation reports to its host, once, last ({@link AppInvocation.report}). The host
 * keeps one native alarm at the earliest `nextWakeAt` it holds, tells open pages when
 * `pagesChanged`, and records the rest.
 */
export interface CallReport {
  /**
   * When `wake()` is next due, in epoch milliseconds, from the app's database after this call:
   * the earliest stored work for code this version has (a due message, a sleeping workflow, a
   * scheduled run, a retry). At or before now when work is waiting; `null` when nothing is stored
   * to run.
   */
  readonly nextWakeAt: number | null;
  /** The app's own data changed in this call (a write to its own tables): the host tells open pages. */
  readonly pagesChanged: boolean;
  readonly status: AppStatus;
  /** What this invocation recorded: spans, logs, run updates and step attempts. `null` when nothing. */
  readonly batch: TelemetryBatch | null;
  /**
   * Events the app emitted that the host has not yet taken, oldest first, at most
   * {@link EVENTS_PER_ANSWER}. Absent when there are none. They come again in every report until
   * the host calls {@link AppEntrypoint.eventsTaken} with the last `seq` it recorded.
   */
  readonly events?: ReadonlyArray<EmittedEvent> | undefined;
  /**
   * Events the host had not taken {@link EVENT_RETENTION_MS} after they were written, which this
   * invocation deleted: how many, and when the oldest was written (epoch milliseconds). Absent
   * when none were.
   */
  readonly eventsDropped?: { readonly count: number; readonly oldestAt: number } | undefined;
}

/** How long an emitted event waits for the host before it is dropped: the store's event retention. */
export const EVENT_RETENTION_MS = 3 * 24 * 60 * 60_000;

/** The most events one report carries. */
export const EVENTS_PER_ANSWER = 100;

export interface MigrateResult {
  /** Migrations applied by this call, in order, as `[id, name]`. Empty when already current. */
  readonly applied: ReadonlyArray<readonly [id: number, name: string]>;
  /**
   * Migrations the app's database has run that this version's source doesn't have, as
   * `[id, name]`: the database keeps their schema, so code written before them may fail.
   * Empty when none.
   */
  readonly unknown: ReadonlyArray<readonly [id: number, name: string]>;
}

export interface AppDescription {
  readonly contractVersion: ContractVersion;
  /** The version of `apps` the app was built with. */
  readonly appsVersion: string;
  /** The version of `effect` bundled with the app. */
  readonly effectVersion: string;
  /**
   * The app's MCP server, `null` when it mounts none. `"unknown"` when the
   * app's Layer could not be built without a database or settings (see
   * `unknownReason`): it is known after the first start.
   */
  readonly mcp: McpDescription | null | "unknown";
  readonly accounts: ReadonlyArray<AccountDeclaration>;
  readonly settings: ReadonlyArray<SettingDeclaration>;
  /** `"unknown"` under the same condition as `mcp`. */
  readonly scheduledJobs: ReadonlyArray<ScheduledJobDescription> | "unknown";
  /** Why `mcp` and `scheduledJobs` are unknown, or `null`. */
  readonly unknownReason: string | null;
  /**
   * The same cause, classified, when the app's Layer could not be built with no
   * settings: a deploy can show "needs setup: STRIPE_SECRET" before it starts.
   */
  readonly startFailure: StartFailure | null;
  /** Path patterns the app marks public (no sign-in). */
  readonly publicPaths: ReadonlyArray<string>;
  /**
   * How many hooks the app registered to run when an account is linked and before one is
   * unlinked (`Accounts.hooks`). Absent in a description from before this field existed.
   */
  readonly hooks?: { readonly onLink: number; readonly onUnlink: number } | undefined;
  /** The app's HTTP limits (`Http.declare`). `firstResponseMs: null` takes the host's default. */
  readonly http: { readonly firstResponseMs: number | null };
  /**
   * The names of the workflows the app registers. `"unknown"` under the same
   * condition as `mcp`. Optional until the runtime reports it.
   */
  readonly workflows?: ReadonlyArray<string> | "unknown" | undefined;
  /** The events the app's MCP server registers (`McpServer.events`). Absent in a description from before this field existed. */
  readonly events?: ReadonlyArray<EventDescription> | undefined;
}

/** An event the app declares, in the shape of today's declared events plus its name. */
export interface EventDescription {
  /** Dotted lower-case words, such as `issue.opened`. */
  readonly name: string;
  readonly description: string;
  /** JSON Schema of the event's data. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** JSON Schema of an object of the fields a subscriber may filter on, each a string, number or boolean. */
  readonly filters: Readonly<Record<string, unknown>>;
}

/**
 * One emitted event, as the runtime hands it to the host. `member` is the member the event is
 * for, as the author named it with `emit`'s `member` option or a member's `account`: a non-empty
 * user id, so only that member's subscriptions may receive it, or `null` for every matching subscription of anyone who
 * may use the app. Nothing is inferred from whose call, run or webhook emitted it. (An outbox row
 * written by apps 2.0.0-next.3 or earlier holds the inferred caller instead, which narrows that
 * event to the caller.) `seq` orders the app's events and names one for acknowledgement.
 */
export interface EmittedEvent {
  readonly seq: number;
  readonly build?: string | null | undefined;
  readonly name: string;
  readonly id: string;
  /** Epoch milliseconds. */
  readonly occurredAt: number;
  /** The event's data, JSON. */
  readonly data: unknown;
  readonly member: string | null;
  /**
   * Executor's id for the member's account the event came from, as the author named it with
   * `emit`'s `account` option, or `null`. Absent from apps 2.0.0-next.5 or earlier.
   */
  readonly account?: string | null | undefined;
}

export interface McpDescription {
  readonly path: string;
  readonly name: string;
  readonly version: string;
  readonly instructions: string | null;
  /**
   * The names of the tools the app registers itself (its toolkits), not those its parts list
   * per member: a deploy warns when one of them is a name Executor lists for the app itself.
   */
  readonly ownTools?: ReadonlyArray<string> | undefined;
  /**
   * The skills the app registers itself that are left out, each with the reason it was refused.
   * The app's tools and its other skills are served without them.
   */
  readonly refusedSkills?:
    | ReadonlyArray<{ readonly uri: string; readonly reason: string }>
    | undefined;
}

export interface ScheduledJobDescription {
  readonly name: string;
  /** The cron expression's fields as given to `Cron` (seconds first when present). */
  readonly cron: string;
  readonly timeZone: string | null;
  /** Epoch milliseconds of the next slot after now. */
  readonly next: number | null;
  /**
   * `ClusterCron`'s own flag. When `false` (Effect's default) each slot is its
   * own run, and the next slot is the one after the run ends. When `true`, runs
   * never overlap and missed slots are caught up in order. Every `wake()` starts
   * a runner, but a job whose chain of runs is stored is not scheduled again at
   * start, so neither mode overlaps a run with itself. Either is a valid choice;
   * reported for the host to show, not to refuse.
   */
  readonly calculateNextRunFromPrevious: boolean;
  /** How old a missed slot may be and still run, in milliseconds. */
  readonly skipIfOlderThanMs: number;
}

export interface AccountDeclaration {
  readonly name: string;
  /** `user`: each member links their own. `app`: an admin links one for the app. */
  readonly owner: "user" | "app";
  readonly provider: ProviderDescription;
  /** Present when the slot holds several accounts per owner: linking another adds it. */
  readonly many?: true | undefined;
}

/**
 * A linkable service, as data. `auth` uses the same shape as today's provider
 * declarations, so a provider declared the same way gets the same identity and
 * the accounts people already linked are offered for it.
 */
export interface ProviderDescription {
  /** Shown to people: "GitHub". */
  readonly name: string;
  /** Sign-in methods by name, e.g. `{ oauth: { type: "oauth2", ... } }` or `{ key: { type: "secrets", ... } }`. */
  readonly auth: Readonly<Record<string, ProviderAuthMethod>>;
  /**
   * Hosts the credential is meant for. `account.http` attaches the token only to these unless the
   * author asks otherwise.
   */
  readonly hosts?: ReadonlyArray<string> | undefined;
  /** Present when the provider checks its accounts: the app runs the check, the host never does. */
  readonly checked?: true | undefined;
}

export type ProviderAuthMethod = OAuth2Method | SecretsMethod;

export interface OAuth2Method {
  readonly type: "oauth2";
  /** An issuer to discover endpoints from (RFC 8414), or the endpoints themselves. */
  readonly discover?: string | undefined;
  readonly authorizationUrl?: string | undefined;
  readonly tokenUrl?: string | undefined;
  readonly revocationUrl?: string | undefined;
  readonly scopes?: ReadonlyArray<string> | undefined;
  readonly authorizationParams?: Readonly<Record<string, string>> | undefined;
  readonly pkce?: false | undefined;
  /** JSON Schema of the token response's fields the app reads. */
  readonly response: Readonly<Record<string, unknown>>;
  readonly [option: string]: unknown;
}

export interface SecretsMethod {
  readonly type: "secrets";
  /** Shown to people: "API key". */
  readonly label: string;
  /** Markdown shown above the fields. */
  readonly guide?: string | undefined;
  /** JSON Schema (draft 2020-12) of the fields a person enters. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Fields that are not secret, so forms show them. */
  readonly plain?: ReadonlyArray<string> | undefined;
  readonly [option: string]: unknown;
}

export interface SettingDeclaration {
  readonly name: string;
  /** `text`: a person types it. `secret`: a person pastes it, and it is never shown again. `generated`: Executor makes a random value once. */
  readonly kind: "text" | "secret" | "generated";
  readonly label: string | null;
  readonly description: string | null;
  readonly default: string | null;
  /** The app answers `check({ setting })` for it. */
  readonly checked: boolean;
}

export interface AccountEvent {
  /** Stable for one link or unlink: a repeated delivery carries the same id. */
  readonly id: string;
  /** `linked`: after the link is saved. `unlinking`: before it is removed, while the token still works. */
  readonly kind: "linked" | "unlinking";
  /**
   * Why it fired. `link` and `unlink`: a person linked or unlinked the account (or replaced it with
   * another). `deploy`: a new version was activated, and every account already linked is offered
   * to the link hook again, so a hook added in a later version also runs for accounts linked
   * before it existed. `removed`: the account, or the app itself, is being
   * removed from Executor.
   */
  readonly cause: "link" | "deploy" | "unlink" | "removed";
  readonly account: LinkedAccount;
  /** The host's id for its record of this delivery: a token the hook asks for is recorded under it. */
  readonly invocation?: string | undefined;
  /**
   * The trace the host recorded this delivery under: the app runs the hook in a span whose parent
   * is `spanId` in `traceId`, so the hook's spans are reachable from the delivery's record.
   */
  readonly trace?: { readonly traceId: string; readonly spanId: string } | undefined;
}

/** A call the host makes into the app itself, with the host's id for its record of it. */
export interface HostCall {
  readonly invocation: string;
}

export interface LinkedAccount extends AccountRef {
  /** The account's name in Executor, e.g. "Work". */
  readonly label: string;
  /** The account's id at the provider, when its check returned one. */
  readonly externalId: string | null;
}

export type AccountEventResult =
  | { readonly ok: true; readonly profile?: AccountProfile | undefined }
  | {
      readonly ok: false;
      readonly error: ContractError;
      readonly profile?: AccountProfile | undefined;
    };

/**
 * Why an account's check failed. `unauthorized`: the credential was refused. `forbidden`: it works
 * but may not do what the app needs. `rate_limited`: the service is limiting requests.
 * `unavailable`: the service did not answer, or answered 408 or 5xx. `rejected`: refused for
 * another reason. `unverified`: the check could not tell, e.g. it ran out of time; it is not
 * counted as a bad credential.
 */
export type AccountCheckKind =
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "unavailable"
  | "rejected"
  | "unverified";

/**
 * What an account's check said, run by the app. `unchecked`: the provider has no check. `info`
 * holds who the account is (`externalId`, `displayName`, `username`, `email`, `avatarUrl`,
 * `profileUrl`) as text; the host treats every value, and a failure's message, as untrusted
 * display text.
 */
export type AccountProfile =
  | { readonly status: "ok"; readonly info: Readonly<Record<string, string>> }
  | { readonly status: "failed"; readonly kind: AccountCheckKind; readonly message: string }
  | { readonly status: "unchecked" };

export interface CheckResult {
  readonly status: "ok" | "failed";
  readonly message: string | null;
}

/** The JSON value of {@link IDENTITY_HEADER}. */
export interface CallerIdentity {
  readonly user: {
    readonly id: string;
    readonly name?: string | undefined;
    readonly email?: string | undefined;
  };
  /** The organization the app is installed in. Local Executor, with one operator, sends `local`. */
  readonly organization: { readonly id: string };
  /**
   * The caller's role in the organization, where the host knows one (hosted).
   * Absent on local Executor.
   */
  readonly role?: "owner" | "admin" | "member" | undefined;
}

/** The Worker Loader `env` the host gives the app's worker. */
export interface AppEnv {
  readonly EXECUTOR: HostCapabilities;
  /** The installed app's id. */
  readonly EXECUTOR_APP_ID: string;
  /** The app's own public address, e.g. `https://my-app.example.com`. */
  readonly EXECUTOR_APP_URL: string;
  /** The contract version the host speaks. */
  readonly EXECUTOR_CONTRACT_VERSION: number;
  /**
   * The build the host loaded this copy of the app for. The copy reports it in
   * {@link AppStatus.build}, so the host can tell a report from another build.
   */
  readonly EXECUTOR_APP_BUILD?: string | undefined;
}

/**
 * One capability object per loaded app. Every method returns plain data. A
 * failure the app should handle comes back as `{ ok: false, error }`, never as
 * a thrown error, so it keeps its shape across RPC.
 */
export interface HostCapabilities {
  readonly accounts: HostAccounts;
  readonly settings: HostSettings;
  readonly files: HostFiles;
  readonly telemetry: HostTelemetry;
  /** Present only where there is a shell. */
  readonly process?: HostProcess | undefined;
  /** Open pages of the app; absent on a host without pages. */
  readonly pages?: HostPages | undefined;
}

export interface ContractError {
  /** A stable machine-readable reason, e.g. `NotLinked`, `NotFound`. */
  readonly reason: string;
  readonly message: string;
  /** Where a person can fix it, e.g. the page that links the account. */
  readonly url?: string | undefined;
  /** For a refusal that ends by itself: how many milliseconds until it does. */
  readonly retryAfterMs?: number | undefined;
}

export type Result<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: ContractError };

export type AccountOwner =
  | { readonly kind: "user"; readonly userId: string }
  | { readonly kind: "app" };

export interface AccountRef {
  /** The name the app declared the account under. */
  readonly name: string;
  readonly owner: AccountOwner;
  /**
   * Executor's id for one linked account. Set on the account a hook receives,
   * so its token is that account's even while another account replaces it.
   */
  readonly accountId?: string | undefined;
}

/**
 * A fresh, real credential. `token` is what goes in `authorization: Bearer`:
 * the OAuth access token, or the one secret of an API-key method. `fields` are
 * every value the account holds (several for a method with more than one field).
 */
export interface AccountCredential {
  /** The provider's `auth` key the member signed in with, e.g. `"oauth"` or `"key"`. */
  readonly method: string;
  /** The account's name in Executor, e.g. "Work". */
  readonly label: string;
  readonly token: string;
  readonly fields: Readonly<Record<string, string>>;
  /** Epoch milliseconds, when known. */
  readonly expiresAt: number | null;
  readonly scopes: ReadonlyArray<string>;
  /** Executor's id for the account the credential is of. Absent from an earlier host. */
  readonly accountId?: string | undefined;
}

export interface AccountOwnerEntry {
  readonly owner: AccountOwner;
  /** The account's name in Executor, e.g. "Work". */
  readonly label: string;
  /** Executor's id for the account. */
  readonly accountId?: string | undefined;
}

/** One account linked under a slot, for one owner. */
export interface AccountListEntry {
  /** Executor's id for the account, stable while it stays linked. */
  readonly accountId: string;
  /** The account's name in Executor, e.g. "Work". */
  readonly label: string;
}

/** The accounts one owner linked under a slot, oldest first, and the page where they link another. */
export interface AccountList {
  readonly accounts: ReadonlyArray<AccountListEntry>;
  readonly url: string | null;
}

/**
 * Error reasons: `NotLinked` (with `url`, the page to link it), `NeedsReconnection`
 * (with `url`), `NotDeclared`, `Unavailable`.
 */
export interface HostAccounts {
  /**
   * A fresh, real credential for the named account and owner. `caller` is the
   * user the app is acting for, when there is one; Executor records each use.
   */
  token(
    account: AccountRef,
    use: {
      /** The member the app says it acts for. */
      readonly caller: string | null;
      /**
       * The host's id for the call the token is used in (`invocation` of the request's
       * `CALL_HEADER`), so Executor records the caller it put on that call beside the claimed one.
       */
      readonly invocation?: string | null | undefined;
    },
  ): Promise<Result<AccountCredential>>;
  /** Every owner who has linked the named account, for `.all`. */
  owners(name: string): Promise<Result<ReadonlyArray<AccountOwnerEntry>>>;
  /** The accounts one owner linked under the named slot, for a slot that holds several. */
  list(name: string, owner: AccountOwner): Promise<Result<AccountList>>;
  /**
   * The provider rejected `token`. Executor renews it (`renewed: true`: ask for
   * a token again) or, when a renewed token is rejected too or the account
   * cannot be renewed, marks it as needing reconnection.
   */
  rejected(account: AccountRef, token: string): Promise<Result<{ readonly renewed: boolean }>>;
}

export interface HostSettings {
  /**
   * The app's settings and secrets, by name, read into Effect's `Config`. A
   * setting nobody has filled in and with no default is absent. `version`
   * changes whenever a value does; the host restarts the app when it changes.
   */
  read(): Promise<
    Result<{
      readonly values: Readonly<Record<string, string>>;
      readonly version: string;
      /**
       * The page where a person fills in the app's settings, named in the error for a missing one;
       * null where this Executor has no settings page for the app.
       */
      readonly url: string | null;
    }>
  >;
}

export interface FileInfo {
  readonly type: "File" | "Directory";
  readonly size: number;
  /** Epoch milliseconds. */
  readonly mtime: number | null;
}

/**
 * The operations behind `FileSystem`. Paths are absolute within the app's own
 * storage (`/` is its root). Reasons: `NotFound`, `AlreadyExists`, `BadResource`,
 * `TooLarge`, `Unsupported`.
 */
export interface HostFiles {
  read(path: string): Promise<Result<Uint8Array>>;
  /** Streams the file's bytes. */
  stream(
    path: string,
    options?: { readonly offset?: number; readonly length?: number },
  ): Promise<Result<ReadableStream<Uint8Array>>>;
  write(
    path: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    options?: { readonly append?: boolean; readonly exclusive?: boolean },
  ): Promise<Result<null>>;
  stat(path: string): Promise<Result<FileInfo>>;
  /** Names of the entries directly inside `path`. */
  list(path: string): Promise<Result<ReadonlyArray<string>>>;
  makeDirectory(path: string, options?: { readonly recursive?: boolean }): Promise<Result<null>>;
  copy(from: string, to: string, options?: { readonly overwrite?: boolean }): Promise<Result<null>>;
  rename(from: string, to: string): Promise<Result<null>>;
  remove(path: string, options?: { readonly recursive?: boolean }): Promise<Result<null>>;
}

export interface SpanRecord {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly kind: "internal" | "server" | "client" | "producer" | "consumer";
  /** Epoch nanoseconds, as decimal strings (bigint does not survive JSON). */
  readonly startTime: string;
  readonly endTime: string;
  /** `interrupted`: ended by an interruption only (a cancel, a workflow suspending, the app being stopped). */
  readonly status: "ok" | "error" | "interrupted";
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly events: ReadonlyArray<{
    readonly name: string;
    readonly time: string;
    readonly attributes: Readonly<Record<string, unknown>>;
  }>;
}

export interface LogRecord {
  /** Epoch milliseconds. */
  readonly time: number;
  readonly level: "Trace" | "Debug" | "Info" | "Warn" | "Error" | "Fatal";
  readonly message: ReadonlyArray<unknown>;
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly traceId: string | null;
  readonly spanId: string | null;
}

export interface TelemetryBatch {
  readonly spans: ReadonlyArray<SpanRecord>;
  readonly logs: ReadonlyArray<LogRecord>;
  /** Changes to runs, in the order they happened. */
  readonly runs?: ReadonlyArray<RunUpdate> | undefined;
  /** Attempts of workflow steps (activities), in the order they ended. */
  readonly steps?: ReadonlyArray<StepAttempt> | undefined;
  /** Spans, logs, runs and steps the app dropped because its buffer was full. */
  readonly dropped?: number | undefined;
}

/** A typed error or defect, made plain. */
export interface RecordedError {
  /** The error's `_tag`, or its class name, or `null`. */
  readonly tag: string | null;
  /** At most 1,000 characters. */
  readonly message: string;
  /** The error's own fields as JSON, at most 1,000 characters encoded; `null` when it has none. */
  readonly detail: unknown;
}

/**
 * - `running`: a workflow body or a scheduled run is executing.
 * - `sleeping`: a workflow waits on a durable clock until `wakeAt`.
 * - `waiting`: a workflow waits on something else (a deferred, a child).
 * - `suspended`: a workflow with `Workflow.SuspendOnFailure` failed and waits for `resume` or a cancel.
 * - `cancelling`: a cancel was sent; the run's final status follows from the result Effect stores.
 * - `parked`: stored for a workflow or job this version does not register; it waits, untouched,
 *   for a version that registers it again. The error names what it waits for.
 * - `retrying`: a scheduled run failed; Effect delivers the slot again until it is a day old.
 * - `skipped`: a scheduled slot older than the job's `skipIfOlderThan` was dropped.
 * - `failed`, `completed`, `cancelled`: ended.
 */
export type RunStatus =
  | "running"
  | "sleeping"
  | "waiting"
  | "suspended"
  | "cancelling"
  | "parked"
  | "retrying"
  | "skipped"
  | "failed"
  | "completed"
  | "cancelled";

export interface RunUpdate {
  readonly run: RunRef;
  readonly status: RunStatus;
  /** Epoch milliseconds. */
  readonly time: number;
  /**
   * The payload a workflow was started with, sent once with its first
   * `running`. At most 4,096 bytes of JSON; a larger payload is replaced by
   * `{ "truncated": true, "bytes": n }` (the app keeps the whole payload).
   */
  readonly payload?: unknown;
  readonly error?: RecordedError | null | undefined;
  /** Epoch milliseconds a sleeping workflow wakes at. */
  readonly wakeAt?: number | null | undefined;
  /** The trace that started the run, or the trace of this attempt. */
  readonly traceId?: string | null | undefined;
  /**
   * The member the app says this run is for: named by `Session.RunsFor`, or carried from the run or
   * account hook that started it. Recorded once, with the run's first record; the app's word, apart
   * from the caller.
   */
  readonly forUser?: string | null | undefined;
  /**
   * The app removed this ended run's state from its database (its retention). The run's record
   * stays, but the run can no longer be run again. The host reads only this flag and the time;
   * `status` is not applied.
   */
  readonly stateCleared?: true | undefined;
}

export interface StepAttempt {
  readonly run: { readonly workflow: string; readonly executionId: string };
  /** The activity's name. */
  readonly step: string;
  /** Effect's attempt number for the activity, from 1. */
  readonly attempt: number;
  readonly status: "ok" | "error" | "suspended";
  /**
   * The engine returned a stored result without running the activity: a
   * workflow body re-executing after a sleep or a `resume`. Not a new attempt.
   */
  readonly replayed: boolean;
  readonly error: RecordedError | null;
  /** Epoch milliseconds. */
  readonly startTime: number;
  readonly durationMs: number;
  readonly traceId: string | null;
}

export interface HostTelemetry {
  export(batch: TelemetryBatch): Promise<void>;
}

export interface HostPages {
  /**
   * The author's `Changes.notify`: the app's data changed in a way its database
   * cannot see. The host tells every open page, which fetches again. Says
   * nothing about what changed; the host may coalesce. (A write to the app's own
   * tables is reported in {@link CallReport.pagesChanged} instead.)
   */
  changed(): Promise<void>;
}

export interface ProcessRequest {
  readonly extendEnv?: boolean | undefined;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly stdin?: ReadableStream<Uint8Array> | undefined;
}

export interface ProcessHandle {
  readonly pid: number;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  /** Resolves with the exit code once the process ends. */
  exitCode(): Promise<number>;
  kill(signal?: string): Promise<void>;
}

export interface HostProcess {
  spawn(request: ProcessRequest): Promise<Result<ProcessHandle>>;
}
