/**
 * A stub app host for workerd: the smallest thing that implements the host
 * side of `contract.ts`. One supervising Durable Object per app holds the
 * alarm and runs the host's trusted `AppDatabase` in its facet `"app"`; the
 * app itself is a stateless `WorkerEntrypoint` loaded with Worker Loader, and
 * every call into it gets a per-invocation `HostSqlBridge` as `db`.
 *
 * Routes:
 * - `/__host/<method>`: call the app's `migrate`, `describe`, `wake` or `cleanup`;
 *   a method that reports answers `{ value, report }`.
 * - `/__host/events-taken?through=<seq>`: acknowledge the app's events up to `seq`.
 * - `/__host/query`: a read-only query over the app's database (`AppDatabase.readOnly`).
 * - `/__host/bridge-check`: drive a bridge directly (transactions, savepoints, the guard, an
 *   abandoned transaction) and answer what each step saw.
 * - `/__host/settled`: answers once no call is open, no `wake()` runs or waits, and no alarm is
 *   armed: everything the app stored has run. `/__host/until` (`{ sql, atLeast }`): answers once
 *   the first value `sql` reads from the app's database is at least `atLeast`. Both look again at
 *   every report and call's end, and every {@link SETTLE_LOOK_MS} (a `wake()` that runs work for
 *   long reports only at its end), and give up after {@link SETTLE_LIMIT_MS}.
 * - `/__host/state`: the armed alarm, the log, telemetry counts, the events dropped, reports.
 * - anything else: forwarded to the app's `serve`. A `x-test-user` header
 *   becomes the identity header; an identity header from outside is removed.
 */
import { DurableObject, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
import {
  type AccountCredential,
  type AccountEvent,
  type AccountOwnerEntry,
  type AccountRef,
  type AppEntrypoint,
  type AppEnv,
  type AppInvocation,
  type AppSql,
  type CallReport,
  type CallerIdentity,
  CALL_HEADER,
  CONTRACT_VERSION,
  type FileInfo,
  IDENTITY_HEADER,
  type Result,
  type SqlTxnCommand,
  type SqlTxnOutcome,
  type TelemetryBatch,
} from "../src/contract.ts";
import { isPublic } from "../src/Access.ts";
import { FileStore } from "./host-files.ts";
import {
  APP_DATABASE_FACET,
  AppDatabase,
  type Invocation,
  openInvocation,
} from "../../apps-host/src/worker/app-database.ts";

export { AppDatabase };

interface HostEnv {
  readonly LOADER: WorkerLoader;
  readonly APPS: DurableObjectNamespace<AppHost>;
  readonly APP_CODE: string;
  readonly APP_NAME: string;
}

const ok = <A>(value: A): Result<A> => ({ ok: true, value });
const fail = (reason: string, message: string): Result<never> => ({
  ok: false,
  error: { reason, message },
});

const telemetry: Array<TelemetryBatch> = [];

class Accounts extends RpcTarget {
  async token(
    account: AccountRef,
    _use: { caller: string | null },
  ): Promise<Result<AccountCredential>> {
    if (account.owner.kind === "user" && account.owner.userId === "nobody") {
      return fail("NotLinked", `${account.name} is not linked`);
    }
    const who = account.owner.kind === "app" ? "app" : account.owner.userId;
    const token = `token-${account.name}-${who}`;
    return ok({
      method: "oauth",
      label: "Default",
      token,
      fields: { access_token: token },
      expiresAt: null,
      scopes: [],
    });
  }
  async owners(_name: string): Promise<Result<ReadonlyArray<AccountOwnerEntry>>> {
    return ok([
      { owner: { kind: "user", userId: "u1" }, label: "Default" },
      { owner: { kind: "user", userId: "u2" }, label: "Default" },
    ]);
  }
  async rejected(_account: AccountRef, _token: string): Promise<Result<{ renewed: boolean }>> {
    return ok({ renewed: true });
  }
}

class Settings extends RpcTarget {
  constructor(private readonly host: DurableObjectStub<AppHost>) {
    super();
  }
  async read(): Promise<Result<{ values: Record<string, string>; version: string; url: string }>> {
    return ok({
      values: { GREETING: "hello from settings", ...(await this.host.settingsRead()) },
      version: "1",
      url: "http://localhost/apps/notes",
    });
  }
}

/** Forwards to the app's host object, which keeps the files in its own storage. */
class Files extends RpcTarget {
  constructor(private readonly host: DurableObjectStub<AppHost>) {
    super();
  }
  read(path: string) {
    return this.host.fileRead(path);
  }
  stream(path: string, options?: { offset?: number; length?: number }) {
    return this.host.fileStream(path, options);
  }
  write(
    path: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    options?: { append?: boolean; exclusive?: boolean },
  ) {
    return this.host.fileWrite(path, data, options);
  }
  stat(path: string) {
    return this.host.fileStat(path);
  }
  list(path: string) {
    return this.host.fileList(path);
  }
  makeDirectory(path: string, options?: { recursive?: boolean }) {
    return this.host.fileMakeDirectory(path, options);
  }
  copy(from: string, to: string) {
    return this.host.fileCopy(from, to);
  }
  rename(from: string, to: string) {
    return this.host.fileRename(from, to);
  }
  remove(path: string, options?: { recursive?: boolean }) {
    return this.host.fileRemove(path, options);
  }
}

class Telemetry extends RpcTarget {
  async export(batch: TelemetryBatch): Promise<void> {
    telemetry.push(batch);
    if (telemetry.length > 200) telemetry.splice(0, telemetry.length - 200);
  }
}

/** The capability object, one per loaded app (`props.app`). */
export class Capabilities extends WorkerEntrypoint<HostEnv, { app: string }> {
  get accounts() {
    return new Accounts();
  }
  get settings() {
    return new Settings(this.env.APPS.get(this.env.APPS.idFromName(this.ctx.props.app)));
  }
  get files() {
    return new Files(this.env.APPS.get(this.env.APPS.idFromName(this.ctx.props.app)));
  }
  get telemetry() {
    return new Telemetry();
  }
}

/** How long the host waits for an invocation's report once its call (or its body) has ended. */
const REPORT_WAIT_MS = 60_000;

/** How long `/__host/settled` and `/__host/until` wait before answering that it did not happen. */
const SETTLE_LIMIT_MS = 25_000;
const SETTLE_LOOK_MS = 250;

/** A local feeder for `/__host/bridge-check`: answers each pull from a list of steps. */
class ScriptedFeeder {
  readonly outcomes: Array<SqlTxnOutcome | null> = [];
  #index = 0;
  constructor(readonly steps: ReadonlyArray<SqlTxnCommand | (() => Promise<SqlTxnCommand>)>) {}
  async next(previous: SqlTxnOutcome | null): Promise<SqlTxnCommand> {
    this.outcomes.push(previous);
    const step = this.steps[this.#index++];
    if (step === undefined) return new Promise<SqlTxnCommand>(() => {});
    return typeof step === "function" ? step() : step;
  }
}

const errorText = (cause: unknown) =>
  cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);

export class AppHost extends DurableObject<HostEnv> {
  /** Calls into the app open now, a streaming response counting until its report is in. */
  #calls = 0;
  #waking: Promise<CallReport | undefined> | undefined;
  #wakeAgain = false;
  /** The earliest wake reported by other calls while a `wake()` ran, which its own report may not see. */
  #reportedDuringWake: number | null = null;
  /** Checks waiting on the next change: a report taken, a call ended, a wake ended. */
  #watchers = new Set<() => void>();

  #changed() {
    for (const watcher of this.#watchers) watcher();
  }

  /** Answer once `check` holds, looking again at every change, or `false` after the limit. */
  #when(check: () => Promise<boolean>): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let done = false;
      let looking = false;
      let again = false;
      const finish = (value: boolean) => {
        if (done) return;
        done = true;
        this.#watchers.delete(look);
        clearTimeout(limit);
        clearInterval(every);
        resolve(value);
      };
      const look = () => {
        if (done) return;
        if (looking) {
          again = true;
          return;
        }
        looking = true;
        check()
          .then(
            (holds) => holds && finish(true),
            () => undefined,
          )
          .finally(() => {
            looking = false;
            if (again) {
              again = false;
              look();
            }
          });
      };
      const limit = setTimeout(() => finish(false), SETTLE_LIMIT_MS);
      const every = setInterval(look, SETTLE_LOOK_MS);
      this.#watchers.add(look);
      look();
    });
  }

  async #settled(): Promise<boolean> {
    return (
      this.#calls === 0 &&
      this.#waking === undefined &&
      (await this.ctx.storage.getAlarm()) === null
    );
  }

  #worker() {
    const name = this.ctx.storage.kv.get<string>("app-name") ?? this.env.APP_NAME;
    return this.env.LOADER.get(`app:${name}`, () => {
      const env: Omit<AppEnv, "EXECUTOR"> & { EXECUTOR: unknown } = {
        EXECUTOR: (this.ctx as unknown as { exports: Record<string, (o: unknown) => unknown> })
          .exports.Capabilities!({ props: { app: name } }),
        EXECUTOR_APP_ID: name,
        EXECUTOR_APP_URL: `https://${name}.apps.test`,
        EXECUTOR_CONTRACT_VERSION: CONTRACT_VERSION,
        EXECUTOR_APP_BUILD: `stub-build:${name}`,
      };
      return {
        compatibilityDate: "2026-07-30",
        compatibilityFlags: ["nodejs_compat"],
        mainModule: "app.js",
        modules: { "app.js": this.env.APP_CODE },
        env: env as Record<string, unknown>,
      };
    });
  }

  #entry(): AppEntrypoint {
    return this.#worker().getEntrypoint() as unknown as AppEntrypoint;
  }

  /** The host's own `AppDatabase`, in the facet the app's data has always lived in. */
  #database(): AppSql {
    return this.ctx.facets.get(APP_DATABASE_FACET, () => ({
      class: (this.ctx as unknown as { exports: { AppDatabase: DurableObjectClass } }).exports
        .AppDatabase,
    })) as unknown as AppSql;
  }

  #invocation(idleTimeoutMs?: number): Invocation {
    return openInvocation(this.#database(), {
      idleTimeoutMs,
      onWorkQueued: () => {
        this.#log("work-queued", null);
        this.ctx.waitUntil(
          this.#wake().then(
            () => undefined,
            () => undefined,
          ),
        );
      },
    });
  }

  #public: Promise<ReadonlyArray<string>> | undefined;
  /** `describe().publicPaths`, read once from the bundle's entrypoint (a deploy would store it). */
  #publicPaths(): Promise<ReadonlyArray<string>> {
    this.#public ??= this.#entry()
      .describe()
      .then((d) => d.publicPaths);
    return this.#public;
  }

  #store: FileStore | undefined;
  get #files(): FileStore {
    this.#store ??= new FileStore(this.ctx.storage.sql);
    return this.#store;
  }
  async fileRead(path: string): Promise<Result<Uint8Array>> {
    return this.#files.read(path);
  }
  async fileStream(
    path: string,
    options?: { offset?: number; length?: number },
  ): Promise<Result<ReadableStream<Uint8Array>>> {
    return this.#files.stream(path, options);
  }
  fileWrite(
    path: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    options?: { append?: boolean; exclusive?: boolean },
  ): Promise<Result<null>> {
    return this.#files.write(path, data, options);
  }
  async fileStat(path: string): Promise<Result<FileInfo>> {
    return this.#files.stat(path);
  }
  async fileList(path: string): Promise<Result<ReadonlyArray<string>>> {
    return this.#files.list(path);
  }
  async fileMakeDirectory(path: string, options?: { recursive?: boolean }): Promise<Result<null>> {
    return this.#files.makeDirectory(path, options);
  }
  async fileCopy(from: string, to: string): Promise<Result<null>> {
    return this.#files.copy(from, to);
  }
  async fileRename(from: string, to: string): Promise<Result<null>> {
    return this.#files.rename(from, to);
  }
  async fileRemove(path: string, options?: { recursive?: boolean }): Promise<Result<null>> {
    return this.#files.remove(path, options);
  }
  /** The largest chunk one write received, so a test can tell a stream from a whole file. */
  async fileLargestChunk(): Promise<number> {
    return this.#files.largestChunk;
  }

  #log(event: string, detail: unknown) {
    this.ctx.storage.kv.put(`log:${String(Date.now()).padStart(15, "0")}:${crypto.randomUUID()}`, {
      event,
      detail,
      at: Date.now(),
    });
  }

  /** The alarm at `at` unless one is armed earlier: a spare wake costs one look, a lost one loses work. */
  async #armEarliest(at: number | null) {
    if (at === null) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current)
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 5, at));
  }

  /** What a host keeps from a report: telemetry, events, its next wake. */
  async #take(report: CallReport, from: "call" | "wake") {
    if (report.batch !== null) {
      telemetry.push(report.batch);
      if (telemetry.length > 200) telemetry.splice(0, telemetry.length - 200);
    }
    this.ctx.storage.kv.put("reports", (this.ctx.storage.kv.get<number>("reports") ?? 0) + 1);
    if (report.pagesChanged)
      this.ctx.storage.kv.put(
        "pages-changed",
        (this.ctx.storage.kv.get<number>("pages-changed") ?? 0) + 1,
      );
    this.ctx.storage.kv.put("start-failure", report.status.failure);
    this.ctx.storage.kv.put("parked", report.status.parked);
    this.ctx.storage.kv.put("events", report.events ?? []);
    if (report.eventsDropped !== undefined)
      this.ctx.storage.kv.put("events-dropped", [
        ...(this.ctx.storage.kv.get<Array<NonNullable<CallReport["eventsDropped"]>>>(
          "events-dropped",
        ) ?? []),
        report.eventsDropped,
      ]);
    this.ctx.storage.kv.put("app-wake", report.nextWakeAt);
    queueMicrotask(() => this.#changed());
    if (from === "wake") {
      const missed = this.#reportedDuringWake;
      const next =
        report.nextWakeAt === null
          ? missed
          : missed === null
            ? report.nextWakeAt
            : Math.min(missed, report.nextWakeAt);
      if (next === null) await this.ctx.storage.deleteAlarm();
      else await this.ctx.storage.setAlarm(Math.max(Date.now() + 5, next));
      return;
    }
    if (this.#waking !== undefined && report.nextWakeAt !== null)
      this.#reportedDuringWake =
        this.#reportedDuringWake === null
          ? report.nextWakeAt
          : Math.min(this.#reportedDuringWake, report.nextWakeAt);
    await this.#armEarliest(report.nextWakeAt);
  }

  /** One call that ends with its method: the report is waited for, taken, and the invocation ended. */
  async #call<A>(
    f: (entry: AppEntrypoint, db: AppInvocation) => Promise<A>,
    from: "call" | "wake" = "call",
  ): Promise<{ value: A; report: CallReport | undefined }> {
    const invocation = this.#invocation();
    this.#calls += 1;
    try {
      const value = await f(this.#entry(), invocation.bridge as unknown as AppInvocation);
      const report = await invocation.reportWithin(REPORT_WAIT_MS);
      if (report === undefined) this.#log("no-report", null);
      else await this.#take(report, from);
      return { value, report };
    } finally {
      invocation.end("the call returned");
      this.#calls -= 1;
      this.#changed();
    }
  }

  /** A streamed or late-reporting call: wait for its report after the response went out. */
  async #settle(invocation: Invocation) {
    try {
      const report = await invocation.reportWithin(REPORT_WAIT_MS);
      if (report === undefined) this.#log("no-report", null);
      else await this.#take(report, "call");
    } finally {
      invocation.end("the request's report is in");
      this.#calls -= 1;
      this.#changed();
    }
  }

  /** Run `wake()`, one at a time: a wake asked for while one runs runs again after it. */
  #wake(): Promise<CallReport | undefined> {
    if (this.#waking !== undefined) {
      this.#wakeAgain = true;
      return this.#waking;
    }
    this.#waking = (async () => {
      let report: CallReport | undefined;
      do {
        this.#wakeAgain = false;
        this.#reportedDuringWake = null;
        const started = Date.now();
        this.#log("wake", null);
        try {
          report = (await this.#call((entry, db) => entry.wake(db), "wake")).report;
          this.#log("woke", { next: report?.nextWakeAt ?? null, ms: Date.now() - started });
          if (report === undefined) await this.ctx.storage.setAlarm(Date.now() + 1_000);
        } catch (cause) {
          this.#log("wake-failed", errorText(cause));
          await this.ctx.storage.setAlarm(Date.now() + 1_000);
        }
      } while (this.#wakeAgain);
      return report;
    })().finally(() => {
      this.#waking = undefined;
      this.#changed();
    });
    return this.#waking;
  }

  /** The app's settings a test has set (`POST /__host/settings`). */
  async settings(): Promise<Record<string, string>> {
    return this.ctx.storage.kv.get<Record<string, string>>("settings") ?? {};
  }

  /** The app reading its settings, counted (`settingsReads` in `/__host/state`). */
  async settingsRead(): Promise<Record<string, string>> {
    this.ctx.storage.kv.put(
      "settings-reads",
      (this.ctx.storage.kv.get<number>("settings-reads") ?? 0) + 1,
    );
    return this.settings();
  }

  /** The alarm: background work is due. */
  override async alarm() {
    this.#log("alarm", { at: Date.now() });
    await this.#wake();
  }

  /**
   * The bridge's own guarantees, driven from here with local feeders: savepoints, a failed
   * statement inside a transaction, the guard against calls that would wait on their own
   * transaction, rollback, an abandoned transaction, the idle limit, and values round-tripping.
   */
  async #bridgeCheck() {
    const seen: Record<string, unknown> = {};
    const db = this.#database();
    await db.exec({ sql: "DROP TABLE IF EXISTS bridge_check" });
    await db.exec({ sql: "CREATE TABLE bridge_check (n INTEGER, v ANY)" });
    const rows = async () =>
      (await db.exec({ sql: "SELECT n FROM bridge_check ORDER BY n" })).rows.map((row) => row[0]);
    const insert = (n: number): SqlTxnCommand => ({
      op: "exec",
      statement: { sql: "INSERT INTO bridge_check (n) VALUES (?)", params: [n] },
    });

    const one = this.#invocation();
    let guard: string | undefined;
    const savepoints = new ScriptedFeeder([
      insert(1),
      { op: "savepoint" },
      insert(2),
      { op: "rollbackTo" },
      { op: "savepoint" },
      insert(3),
      { op: "savepoint" },
      insert(30),
      { op: "release" },
      { op: "release" },
      async () => {
        guard = await one.bridge.exec({ sql: "SELECT 1" }).then(
          () => "allowed",
          (cause: unknown) => errorText(cause),
        );
        return { op: "exec", statement: { sql: "INSERT INTO no_such_table VALUES (1)" } };
      },
      {
        op: "batch",
        statements: [
          { sql: "INSERT INTO bridge_check (n) VALUES (4)" },
          { sql: "INSERT INTO nope VALUES (1)" },
        ],
      },
      insert(5),
      { op: "commit" },
    ]);
    const started = Date.now();
    seen["savepoints"] = await one.bridge.transact(savepoints);
    seen["savepointsMs"] = Date.now() - started;
    seen["afterSavepoints"] = await rows();
    seen["failedStatement"] = savepoints.outcomes[11];
    seen["failedBatch"] = savepoints.outcomes[12];
    seen["guard"] = guard;
    seen["openAfter"] = one.openTransactions();

    seen["rollback"] = await one.bridge.transact(
      new ScriptedFeeder([insert(6), { op: "savepoint" }, insert(7), { op: "rollback" }]),
    );
    seen["afterRollback"] = await rows();

    const abandoned = one.bridge.transact(new ScriptedFeeder([insert(8)]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    seen["openWhileAbandoned"] = one.openTransactions();
    const ending = Date.now();
    one.end("the check ended it");
    seen["abandoned"] = await abandoned.then(
      (value) => value,
      (cause: unknown) => errorText(cause),
    );
    seen["abandonedEndMs"] = Date.now() - ending;
    seen["afterAbandoned"] = await rows();
    seen["afterEnd"] = await one.bridge.exec({ sql: "SELECT 1" }).then(
      () => "allowed",
      (cause: unknown) => errorText(cause),
    );

    const idle = this.#invocation(300);
    const idleStarted = Date.now();
    seen["idle"] = await idle.bridge.transact(new ScriptedFeeder([insert(9)])).then(
      (value) => value,
      (cause: unknown) => errorText(cause),
    );
    seen["idleMs"] = Date.now() - idleStarted;
    seen["afterIdle"] = await rows();
    idle.end("done");

    const values = this.#invocation();
    const blob = new Uint8Array([0, 1, 2, 254, 255]);
    await values.bridge.exec({
      sql: "INSERT INTO bridge_check (n, v) VALUES (?, ?), (?, ?), (?, ?), (?, ?)",
      params: [100, blob, 101, null, 102, 1.5, 103, "text ✓"],
    });
    const read = await values.bridge.exec({
      sql: "SELECT n, v, typeof(v) FROM bridge_check WHERE n >= 100 ORDER BY n",
    });
    seen["values"] = read.rows.map(([n, v, type]) => [
      n,
      v instanceof Uint8Array ? { bytes: [...v] } : v,
      type,
    ]);
    seen["rowsWritten"] = (
      await values.bridge.exec({ sql: "UPDATE bridge_check SET v = v WHERE n >= 100" })
    ).rowsWritten;
    values.end("done");
    return seen;
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const named = request.headers.get("x-test-app");
    if (named !== null && this.ctx.storage.kv.get("app-name") === undefined)
      this.ctx.storage.kv.put("app-name", named);
    if (url.pathname.startsWith("/__host/")) {
      const method = url.pathname.slice("/__host/".length);
      const started = Date.now();
      const answer = async (
        f: () => Promise<{ value: unknown; report: CallReport | undefined }>,
      ) => {
        try {
          const { value, report } = await f();
          const batch: TelemetryBatch | null | undefined = report?.batch;
          return Response.json({
            value: value ?? null,
            report:
              report === undefined
                ? null
                : {
                    ...report,
                    batch:
                      batch === null
                        ? null
                        : {
                            spans: batch?.spans.length ?? 0,
                            logs: batch?.logs.length ?? 0,
                            runs: batch?.runs ?? [],
                          },
                  },
            ms: Date.now() - started,
          });
        } catch (cause) {
          return Response.json({ error: errorText(cause) }, { status: 500 });
        }
      };
      if (method === "describe") {
        const value = await this.#entry().describe();
        return Response.json({ value, ms: Date.now() - started });
      }
      if (method === "migrate") return answer(() => this.#call((entry, db) => entry.migrate(db)));
      if (method === "cleanup") return answer(() => this.#call((entry, db) => entry.cleanup(db)));
      if (method === "wake")
        return answer(async () => ({ value: null, report: await this.#wake() }));
      if (method === "query" && request.method === "POST") {
        const { sql } = (await request.json()) as { sql: string };
        const value = await this.#database().readOnly({
          sql,
          maxRows: 1_000,
          maxBytes: 1_000_000,
          maxCellChars: 200,
        });
        return Response.json({ value, ms: Date.now() - started });
      }
      if (method === "sql" && request.method === "POST") {
        const { sql, params } = (await request.json()) as {
          sql: string;
          params?: Array<string | number | null>;
        };
        try {
          return Response.json({ value: await this.#database().exec({ sql, params }) });
        } catch (cause) {
          return Response.json({ error: errorText(cause) }, { status: 500 });
        }
      }
      if (method === "events-taken" && request.method === "POST") {
        const through = Number(url.searchParams.get("through"));
        return answer(() => this.#call((entry, db) => entry.eventsTaken(through, db)));
      }
      if (method === "account-event" && request.method === "POST") {
        const event = (await request.json()) as AccountEvent;
        return answer(() => this.#call((entry, db) => entry.accountEvent(event, db)));
      }
      if (method === "run-job" && request.method === "POST") {
        const { name } = (await request.json()) as { name: string };
        return answer(() => this.#call((entry, db) => entry.runJob({ name }, db)));
      }
      if (method === "settled")
        return Response.json({ settled: await this.#when(() => this.#settled()) });
      if (method === "until" && request.method === "POST") {
        const { sql, atLeast } = (await request.json()) as { sql: string; atLeast: number };
        const database = this.#database();
        const reached = await this.#when(async () => {
          const value = (await database.exec({ sql })).rows[0]?.[0];
          return Number(value ?? 0) >= atLeast;
        });
        return Response.json({ reached });
      }
      if (method === "bridge-check") {
        try {
          return Response.json({ value: await this.#bridgeCheck() });
        } catch (cause) {
          return Response.json({ error: errorText(cause) }, { status: 500 });
        }
      }
      if (method === "settings" && request.method === "POST") {
        const values = (await request.json()) as Record<string, string>;
        this.ctx.storage.kv.put("settings", { ...(await this.settings()), ...values });
        return Response.json({ ok: true });
      }
      if (method === "state") {
        return Response.json({
          alarm: await this.ctx.storage.getAlarm(),
          waking: this.#waking !== undefined,
          settingsReads: this.ctx.storage.kv.get<number>("settings-reads") ?? 0,
          eventsDropped: this.ctx.storage.kv.get("events-dropped") ?? [],
          events: this.ctx.storage.kv.get("events") ?? [],
          reports: this.ctx.storage.kv.get<number>("reports") ?? 0,
          pagesChanged: this.ctx.storage.kv.get<number>("pages-changed") ?? 0,
          startFailure: this.ctx.storage.kv.get("start-failure") ?? null,
          parked: this.ctx.storage.kv.get("parked") ?? [],
          open: this.#calls,
          wake: this.ctx.storage.kv.get<number | null>("app-wake") ?? null,
          log: [...this.ctx.storage.kv.list({ prefix: "log:" })].map(([, value]) => value),
          telemetry: {
            batches: telemetry.length,
            dropped: telemetry.reduce((sum, b) => sum + (b.dropped ?? 0), 0),
            runs: telemetry.flatMap((b) => b.runs ?? []),
            spans: telemetry.flatMap((b) => b.spans.map((s) => s.name)),
            failedSpans: telemetry.flatMap((b) =>
              b.spans
                .filter((s) => s.status === "error")
                .map((s) => ({
                  name: s.name,
                  type: s.attributes["error.type"] ?? null,
                  message: s.attributes["exception.message"] ?? null,
                })),
            ),
            logs: telemetry.flatMap((b) =>
              b.logs.map((l) => ({ time: l.time, message: l.message.map(String).join(" ") })),
            ),
          },
        });
      }
      return new Response("unknown host method", { status: 404 });
    }
    if (
      request.headers.get("x-test-outsider") !== null &&
      !isPublic(await this.#publicPaths(), url.pathname)
    ) {
      return new Response("Sign in to reach this app", { status: 401 });
    }
    const headers = new Headers(request.headers);
    headers.delete(IDENTITY_HEADER);
    headers.delete(CALL_HEADER);
    const outsider = request.headers.get("x-test-outsider") !== null;
    const within = headers.get("x-test-first-response-ms");
    headers.delete("x-test-first-response-ms");
    if (outsider || within !== null)
      headers.set(
        CALL_HEADER,
        JSON.stringify({
          invocation: crypto.randomUUID(),
          via: outsider ? "public" : "request",
          reference: null,
          ...(within === null ? {} : { firstResponseBy: Date.now() + Number(within) }),
        }),
      );
    const user = headers.get("x-test-user");
    headers.delete("x-test-user");
    if (user !== null) {
      const identity: CallerIdentity = {
        user: { id: user, name: `User ${user}` },
        organization: { id: "local" },
      };
      headers.set(IDENTITY_HEADER, JSON.stringify(identity));
    }
    const stopAfter = headers.get("x-test-stop-after-ms");
    headers.delete("x-test-stop-after-ms");
    const invocation = this.#invocation();
    this.#calls += 1;
    const stopping =
      stopAfter === null ? undefined : setTimeout(() => invocation.stop(), Number(stopAfter));
    let response: Response;
    try {
      response = await this.#entry()
        .serve(new Request(request, { headers }), invocation.bridge as unknown as AppInvocation)
        .finally(() => clearTimeout(stopping));
    } catch (cause) {
      this.ctx.waitUntil(this.#settle(invocation));
      throw cause;
    }
    this.ctx.waitUntil(this.#settle(invocation));
    if (response.body === null) return response;
    // external: workerd sends a body from a JavaScript stream chunked, dropping its content-length, unless the length is fixed.
    const length = response.headers.get("content-length");
    return length === null
      ? response
      : new Response(response.body.pipeThrough(new FixedLengthStream(Number(length))), response);
  }
}

export default {
  fetch(request: Request, env: HostEnv) {
    const app = request.headers.get("x-test-app") ?? env.APP_NAME;
    return env.APPS.get(env.APPS.idFromName(app)).fetch(request);
  },
};
