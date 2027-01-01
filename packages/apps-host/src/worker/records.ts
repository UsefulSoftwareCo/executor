import type {
  QueryRequest,
  QueryResult,
  RecordedError,
  Result,
  RunRef,
  RunStatus,
  RunUpdate,
  SpanRecord,
  StepAttempt,
  TelemetryBatch,
  LogRecord,
} from "../../../apps-next/src/contract.ts";
import type { AppDefect } from "../contracts/host-api.ts";
import { readOnlyQuery } from "../../../apps-next/src/internal/query.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export const RETENTION = {
  callsMs: 30 * DAY_MS,
  failedMs: 90 * DAY_MS,
  runsMs: 90 * DAY_MS,
  removedMs: 30 * DAY_MS,
  maxBytes: 500 * 1024 * 1024,
} as const;

export const READ_LIMITS = {
  maxRows: 500,
  maxBytes: 256 * 1024,
  maxCellChars: 4_000,
  pageSize: 100,
} as const;

export const WRITE_LIMITS = {
  errorMessageChars: 1_000,
  payloadBytes: 4_096,
  spansPerRow: 500,
} as const;

export type InvocationKind =
  | "tool"
  | "mcp"
  | "request"
  | "wake"
  | "migrate"
  | "hook"
  | "run-control"
  | "query"
  | "internal";

export const APPROVAL_EXPIRED =
  "Nobody answered this approval before it expired, so the call did not go on.";

export const OUTCOME_UNKNOWN =
  "The app host that ran this call was replaced before it recorded how the call ended, so whether it finished is not known. The caller's own answer says what it got.";

export type InvocationOutcome =
  | "ok"
  | "tool_error"
  | "error"
  | "crashed"
  | "cut_off"
  | "refused"
  | "awaiting_approval"
  | "approved"
  | "denied"
  | "undelivered"
  | "unknown"
  | "running";

export interface Invocation {
  readonly id: string;
  readonly kind: InvocationKind;
  readonly name: string | null;
  readonly via: string | null;
  readonly callerUser: string | null;
  readonly callerOrg: string | null;
  readonly reference: string | null;
  readonly traceId: string | null;
  readonly version: string | null;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outcome: InvocationOutcome;
  readonly statusCode: number | null;
  readonly errorTag: string | null;
  readonly errorMessage: string | null;
  readonly bytesOut: number | null;
  readonly approval?: string | null | undefined;
  readonly reasons?: ReadonlyArray<string> | null | undefined;
  readonly start?: InvocationStart | null | undefined;
  readonly startMs?: number | null | undefined;
  readonly cpuMs?: number | null | undefined;
  readonly wallMs?: number | null | undefined;
  readonly measured?: boolean | undefined;
  readonly page?: PageBuildTimes | null | undefined;
  readonly defect?: AppDefect | null | undefined;
}

export interface PageBuildTimes {
  readonly installMs: number;
  readonly buildMs: number;
}

export interface Usage {
  readonly invocation: string;
  readonly cpuMs: number;
  readonly wallMs: number;
  readonly outcome: string;
  readonly message?: string | undefined;
  readonly exception?: string | undefined;
}

export interface UsageToday {
  readonly day: string;
  readonly measured: boolean;
  readonly cpuMs: number;
  readonly wallMs: number;
  readonly calls: number;
}

export interface RunUsage {
  readonly measured: boolean;
  readonly cpuMs: number;
  readonly wallMs: number;
  readonly wakes: number;
}

export type InvocationStart = "warm" | "cold";

export interface IngestContext {
  readonly version: string | null;
  readonly invocation?: string | null | undefined;
}

export interface RecordsStorage {
  readonly sql: {
    exec(query: string, ...bindings: Array<unknown>): SqlCursorLike;
    readonly databaseSize: number;
  };
  transactionSync<T>(closure: () => T): T;
}

interface SqlCursorLike extends Iterable<Record<string, unknown>> {
  readonly columnNames: ReadonlyArray<string>;
  readonly rowsRead: number;
  readonly rowsWritten: number;
  raw(): Iterable<ReadonlyArray<unknown>>;
  toArray(): Array<Record<string, unknown>>;
  one(): Record<string, unknown>;
}

const MIGRATIONS: ReadonlyArray<ReadonlyArray<string>> = [
  [
    `CREATE TABLE records_invocations (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT,
      via TEXT,
      caller_user TEXT,
      caller_org TEXT,
      reference TEXT,
      trace_id TEXT,
      version TEXT,
      started_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      outcome TEXT NOT NULL,
      status_code INTEGER,
      error_tag TEXT,
      error_message TEXT,
      bytes_out INTEGER
    )`,
    `CREATE INDEX records_invocations_started ON records_invocations (started_at)`,
    `CREATE INDEX records_invocations_trace ON records_invocations (trace_id)`,
    `CREATE TABLE records_traces (
      trace_id TEXT NOT NULL,
      part INTEGER NOT NULL,
      invocation TEXT,
      version TEXT,
      root TEXT,
      started_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL,
      span_count INTEGER NOT NULL,
      log_count INTEGER NOT NULL,
      spans TEXT NOT NULL,
      logs TEXT NOT NULL,
      PRIMARY KEY (trace_id, part)
    )`,
    `CREATE INDEX records_traces_started ON records_traces (started_at)`,
    `CREATE TABLE records_runs (
      run TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      execution_id TEXT,
      slot TEXT,
      status TEXT NOT NULL,
      payload TEXT,
      caller_user TEXT,
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ended_at INTEGER,
      wake_at INTEGER,
      executions INTEGER NOT NULL DEFAULT 0,
      generation INTEGER NOT NULL DEFAULT 1,
      version_started TEXT,
      version_last TEXT,
      error TEXT,
      trace_id TEXT
    )`,
    `CREATE INDEX records_runs_updated ON records_runs (updated_at)`,
    `CREATE TABLE records_steps (
      run TEXT NOT NULL,
      generation INTEGER NOT NULL,
      step TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      replayed INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      error TEXT,
      version TEXT,
      trace_id TEXT,
      PRIMARY KEY (run, generation, step, attempt, started_at)
    )`,
  ],
  [
    `ALTER TABLE records_invocations ADD COLUMN approval TEXT`,
    `CREATE INDEX records_invocations_approval ON records_invocations (approval)`,
  ],
  [
    `ALTER TABLE records_invocations ADD COLUMN start TEXT`,
    `ALTER TABLE records_invocations ADD COLUMN start_ms INTEGER`,
    `CREATE INDEX records_invocations_start ON records_invocations (start, started_at)`,
  ],
  [
    `CREATE TABLE records_removed (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      ended_at INTEGER,
      removed_at INTEGER NOT NULL,
      reason TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    )`,
    `CREATE INDEX records_removed_at ON records_removed (removed_at)`,
    `CREATE TABLE records_trims (
      kind TEXT PRIMARY KEY,
      removed INTEGER NOT NULL,
      last_at INTEGER NOT NULL
    )`,
    `ALTER TABLE records_runs ADD COLUMN state_cleared_at INTEGER`,
    `CREATE INDEX records_runs_ended ON records_runs (ended_at)`,
  ],
  [
    `ALTER TABLE records_invocations ADD COLUMN cpu_ms INTEGER`,
    `ALTER TABLE records_invocations ADD COLUMN wall_ms INTEGER`,
  ],
  [
    `ALTER TABLE records_invocations ADD COLUMN page_install_ms INTEGER`,
    `ALTER TABLE records_invocations ADD COLUMN page_build_ms INTEGER`,
  ],
  [`ALTER TABLE records_invocations ADD COLUMN defect TEXT`],
  [
    `CREATE TABLE records_usage_days (
      day TEXT PRIMARY KEY,
      cpu_ms INTEGER NOT NULL,
      wall_ms INTEGER NOT NULL,
      events INTEGER NOT NULL
    )`,
  ],
  [
    `ALTER TABLE records_runs ADD COLUMN for_user TEXT`,
    `CREATE INDEX records_runs_for_user ON records_runs (for_user, updated_at)`,
  ],
  [`ALTER TABLE records_invocations ADD COLUMN reasons TEXT`],
];

// external: SQLite writes one more row for each index that holds a column the SET names, even when its value stays the same, and Cloudflare bills every row written. started_at, trace_id and approval never change once a call has begun, so they are left out.
const FINISH_KEEPS_INDEXES = `ON CONFLICT (id) DO UPDATE SET
         duration_ms = excluded.duration_ms, outcome = excluded.outcome,
         status_code = excluded.status_code, error_tag = excluded.error_tag,
         error_message = excluded.error_message, bytes_out = excluded.bytes_out,
         start = excluded.start, start_ms = excluded.start_ms, defect = excluded.defect`;

export type RemovalReason = "period" | "cap";

const CAP_TRIM_BATCH = 50;
// external: on Cloudflare a Durable Object's SQLite takes about a quarter of a second to read a million rows, or to write 5,000.
const CAP_TRIM_ROWS_READ = 1_000_000;
const CAP_TRIM_ROWS_WRITTEN = 5_000;
const CAP_TRIM_PARTS = 100;
const UNFINISHED_BATCH = "batch ";
const CROWDED_SHARE_OF_CAP = 1.05;
const MEASURED_TOMBSTONE_BYTES = 200;
const TOMBSTONE_SHARE_OF_CAP = 10;

interface RowsUsed {
  readonly read: number;
  readonly written: number;
}

interface Trimmable {
  readonly kind: "call" | "trace" | "run";
  readonly id: string;
  readonly at: number;
}

export interface Removed {
  readonly kind: "run" | "trace";
  readonly id: string;
  readonly endedAt: number | null;
  readonly removedAt: number;
  readonly reason: RemovalReason;
}

export interface Trims {
  readonly bytes: number;
  readonly capBytes: number;
  readonly calls: number;
  readonly traces: number;
  readonly runs: number;
  readonly lastAt: number | null;
  readonly oldestCall: number | null;
  readonly oldestTrace: number | null;
  readonly oldestRun: number | null;
  readonly nothingLeftToTrim: boolean;
}

const TERMINAL: ReadonlySet<RunStatus> = new Set(["completed", "failed", "cancelled", "skipped"]);

export const runKey = (run: RunRef): string =>
  run.kind === "workflow"
    ? `workflow:${run.workflow}:${run.executionId}`
    : `scheduled:${run.job}:${run.slot}`;

export const parseRunKey = (key: string): RunRef | undefined => {
  const [kind, name, ...rest] = key.split(":");
  const id = rest.join(":");
  if (name === undefined || id === "") return undefined;
  if (kind === "workflow") return { kind, workflow: name, executionId: id };
  if (kind === "scheduled") return { kind, job: name, slot: id };
  return undefined;
};

const json = (value: unknown): string | null =>
  value === undefined || value === null ? null : JSON.stringify(value);
const parse = (text: unknown): unknown => (typeof text === "string" ? JSON.parse(text) : null);
const clip = (text: string | null | undefined, chars: number) =>
  text === null || text === undefined
    ? null
    : text.length > chars
      ? `${text.slice(0, chars)}…`
      : text;
const nanosToMs = (nanos: string) => Number(BigInt(nanos) / 1_000_000n);

const boundedPayload = (payload: unknown): string | null => {
  if (payload === undefined) return null;
  const text = JSON.stringify(payload);
  if (text === undefined) return null;
  const bytes = new TextEncoder().encode(text).byteLength;
  return bytes > WRITE_LIMITS.payloadBytes ? JSON.stringify({ truncated: true, bytes }) : text;
};

export interface CallsFilter {
  readonly since?: number | undefined;
  readonly until?: number | undefined;
  readonly kind?: InvocationKind | undefined;
  readonly outcome?: InvocationOutcome | "failed" | undefined;
  readonly name?: string | undefined;
  readonly callerUser?: string | undefined;
  readonly approval?: string | undefined;
  readonly reference?: string | undefined;
  readonly start?: InvocationStart | undefined;
  readonly limit?: number | undefined;
  readonly before?: number | undefined;
}

export interface RunsFilter {
  readonly kind?: "workflow" | "scheduled" | undefined;
  readonly name?: string | undefined;
  readonly status?: RunStatus | undefined;
  readonly since?: number | undefined;
  readonly callerUser?: string | undefined;
  readonly forUser?: string | undefined;
  readonly readableBy?: string | undefined;
  readonly limit?: number | undefined;
  readonly before?: number | undefined;
}

export interface RunRow {
  readonly run: RunRef;
  readonly key: string;
  readonly kind: "workflow" | "scheduled";
  readonly name: string;
  readonly status: RunStatus;
  readonly payload: unknown;
  readonly callerUser: string | null;
  readonly forUser: string | null;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly endedAt: number | null;
  readonly wakeAt: number | null;
  readonly executions: number;
  readonly generation: number;
  readonly versionStarted: string | null;
  readonly versionLast: string | null;
  readonly error: RecordedError | null;
  readonly traceId: string | null;
  readonly stateClearedAt: number | null;
}

export interface StepSummary {
  readonly step: string;
  readonly generation: number;
  readonly attempts: number;
  readonly replays: number;
  readonly status: "ok" | "error" | "suspended";
  readonly firstAt: number;
  readonly lastAt: number;
  readonly durationMs: number;
  readonly version: string | null;
  readonly error: RecordedError | null;
  readonly trace: string | null;
}

export interface TraceSpan extends SpanRecord {
  readonly replayed: boolean;
  readonly folded: number;
}

export interface TraceView {
  readonly traceId: string;
  readonly invocation: Invocation | null;
  readonly spans: ReadonlyArray<TraceSpan>;
  readonly logs: ReadonlyArray<LogRecord>;
  readonly focused: boolean;
  readonly folded: number;
}

const ENGINE_SPAN =
  /^(?:WorkflowEngine\.|DurableClock\/|Workflow\/[^.]+\.(?:client\.run|client\.activity|activity|deferred)$)/u;
const BOOKKEEPING_SQL =
  /\b(?:apps_runs|cluster_messages|cluster_replies|cluster_runners|cluster_locks)\b/u;

export const isEnginePlumbing = (span: SpanRecord): boolean =>
  ENGINE_SPAN.test(span.name) ||
  (span.name === "sqlite" && BOOKKEEPING_SQL.test(String(span.attributes["db.query.text"] ?? "")));

// external: Effect's McpServer announces every tool, resource and prompt while an app's server registers it, each as a trace of its own that belongs to no call.
const LIST_ANNOUNCEMENT =
  /^McpServer\/Notifications\.notifications\/(?:tools|resources|prompts)\/list_changed$/u;

const isListAnnouncement = (span: SpanRecord): boolean =>
  span.parentSpanId === null && span.status === "ok" && LIST_ANNOUNCEMENT.test(span.name);

const fold = (spans: ReadonlyArray<SpanRecord>, logs: ReadonlyArray<LogRecord>, full: boolean) => {
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const hidden = (span: SpanRecord) => !full && isEnginePlumbing(span);
  const shownAncestor = (spanId: string | null): string | null => {
    let current = spanId;
    const seen = new Set<string>();
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      const span = byId.get(current);
      if (span === undefined) return current;
      if (!hidden(span)) return current;
      current = span.parentSpanId;
    }
    return null;
  };
  const counts = new Map<string | null, number>();
  for (const span of spans)
    if (hidden(span)) {
      const owner = shownAncestor(span.parentSpanId);
      counts.set(owner, (counts.get(owner) ?? 0) + 1);
    }
  const shown: Array<TraceSpan> = spans
    .filter((span) => !hidden(span))
    .map((span) => ({
      ...span,
      parentSpanId: shownAncestor(span.parentSpanId),
      replayed: span.attributes["workflow.replayed"] === true,
      folded: counts.get(span.spanId) ?? 0,
    }));
  const shownIds = new Set(shown.map((span) => span.spanId));
  let total = 0;
  for (const count of counts.values()) total += count;
  return {
    spans: shown,
    logs: logs.map((log) =>
      log.spanId === null || shownIds.has(log.spanId) || !byId.has(log.spanId)
        ? log
        : { ...log, spanId: shownAncestor(log.spanId) },
    ),
    folded: total,
  };
};

const invocationOf = (row: Record<string, unknown>): Invocation => ({
  id: String(row.id),
  kind: row.kind as InvocationKind,
  name: (row.name as string | null) ?? null,
  via: (row.via as string | null) ?? null,
  callerUser: (row.caller_user as string | null) ?? null,
  callerOrg: (row.caller_org as string | null) ?? null,
  reference: (row.reference as string | null) ?? null,
  traceId: (row.trace_id as string | null) ?? null,
  version: (row.version as string | null) ?? null,
  startedAt: Number(row.started_at),
  durationMs: Number(row.duration_ms),
  outcome: row.outcome as InvocationOutcome,
  statusCode: row.status_code === null ? null : Number(row.status_code),
  errorTag: (row.error_tag as string | null) ?? null,
  errorMessage: (row.error_message as string | null) ?? null,
  bytesOut: row.bytes_out === null ? null : Number(row.bytes_out),
  approval: (row.approval as string | null | undefined) ?? null,
  reasons:
    typeof row.reasons === "string" ? (JSON.parse(row.reasons) as ReadonlyArray<string>) : null,
  start: (row.start as InvocationStart | null | undefined) ?? null,
  startMs: row.start_ms === null || row.start_ms === undefined ? null : Number(row.start_ms),
  cpuMs: row.cpu_ms === null || row.cpu_ms === undefined ? null : Number(row.cpu_ms),
  wallMs: row.wall_ms === null || row.wall_ms === undefined ? null : Number(row.wall_ms),
  page:
    row.page_install_ms === null || row.page_install_ms === undefined
      ? null
      : { installMs: Number(row.page_install_ms), buildMs: Number(row.page_build_ms) },
  defect: (parse(row.defect) as AppDefect | null) ?? null,
});

const forUserOf = (value: unknown) =>
  typeof value === "string" && value.length > 0 ? value.slice(0, 200) : null;

const runOf = (row: Record<string, unknown>): RunRow => ({
  run: parseRunKey(String(row.run)) as RunRef,
  key: String(row.run),
  kind: row.kind as "workflow" | "scheduled",
  name: String(row.name),
  status: row.status as RunStatus,
  payload: parse(row.payload),
  callerUser: (row.caller_user as string | null) ?? null,
  forUser: (row.for_user as string | null) ?? null,
  startedAt: Number(row.started_at),
  updatedAt: Number(row.updated_at),
  endedAt: row.ended_at === null ? null : Number(row.ended_at),
  wakeAt: row.wake_at === null ? null : Number(row.wake_at),
  executions: Number(row.executions),
  generation: Number(row.generation),
  versionStarted: (row.version_started as string | null) ?? null,
  versionLast: (row.version_last as string | null) ?? null,
  error: parse(row.error) as RecordedError | null,
  traceId: (row.trace_id as string | null) ?? null,
  stateClearedAt:
    row.state_cleared_at === null || row.state_cleared_at === undefined
      ? null
      : Number(row.state_cleared_at),
});

export class Records {
  readonly #storage: RecordsStorage;
  readonly #now: () => number;

  readonly #maxBytes: number;

  get capBytes(): number {
    return this.#maxBytes;
  }

  readonly #measuresUsage: boolean;

  get measuresUsage(): boolean {
    return this.#measuresUsage;
  }

  #runningSweptTo = 0;
  #approvalsSweptTo = 0;

  constructor(
    storage: RecordsStorage,
    options: {
      readonly now?: () => number;
      readonly maxBytes?: number | undefined;
      readonly measuresUsage?: boolean | undefined;
    } = {},
  ) {
    this.#storage = storage;
    this.#now = options.now ?? Date.now;
    this.#maxBytes = options.maxBytes ?? RETENTION.maxBytes;
    this.#measuresUsage = options.measuresUsage === true;
    this.#migrate();
  }

  #exec(query: string, ...bindings: Array<unknown>) {
    const cursor = this.#storage.sql.exec(query, ...bindings);
    this.#metered?.push(cursor);
    return cursor;
  }

  #metered: Array<SqlCursorLike> | undefined;

  #countingRows(work: (used: () => RowsUsed) => void): void {
    const cursors: Array<SqlCursorLike> = [];
    const counted = { read: 0, written: 0 };
    const used = () => {
      for (const cursor of cursors.splice(0)) {
        counted.read += cursor.rowsRead;
        counted.written += cursor.rowsWritten;
      }
      return counted;
    };
    this.#metered = cursors;
    try {
      work(used);
    } finally {
      this.#metered = undefined;
    }
  }

  get bytes(): number {
    return this.#storage.sql.databaseSize;
  }

  get crowded(): boolean {
    return this.#storage.sql.databaseSize > this.#maxBytes * CROWDED_SHARE_OF_CAP;
  }

  #migrate() {
    this.#exec("CREATE TABLE IF NOT EXISTS records_schema (version INTEGER NOT NULL)");
    const current = this.#exec("SELECT max(version) AS v FROM records_schema").one().v;
    const from = current === null ? 0 : Number(current);
    if (from >= MIGRATIONS.length) return;
    this.#storage.transactionSync(() => {
      for (let version = from; version < MIGRATIONS.length; version++) {
        for (const statement of MIGRATIONS[version]!) this.#exec(statement);
        this.#exec("INSERT INTO records_schema (version) VALUES (?)", version + 1);
      }
    });
  }

  closeCall(id: string, tag: string, message: string, now: number): void {
    this.#exec(
      `UPDATE records_invocations
         SET outcome = 'crashed', error_tag = ?, error_message = ?,
             duration_ms = MAX(0, ? - started_at)
       WHERE id = ? AND outcome = 'running'`,
      clip(tag, 200),
      clip(message, WRITE_LIMITS.errorMessageChars),
      now,
      id,
    );
  }

  closeRunning(
    tag: string,
    message: string,
    now: number,
    startedBefore: number,
    outcome: "cut_off" | "unknown" = "cut_off",
  ): void {
    this.#exec(
      `UPDATE records_invocations
         SET outcome = ?, error_tag = ?, error_message = ?,
             duration_ms = MAX(0, ? - started_at)
       WHERE start IS NULL AND outcome = 'running' AND started_at < ?`,
      outcome,
      clip(tag, 200),
      clip(message, WRITE_LIMITS.errorMessageChars),
      now,
      startedBefore,
    );
  }

  begin(row: Invocation): boolean {
    if (this.has(row.id)) return false;
    this.invocation(row);
    return true;
  }

  has(id: string): boolean {
    return this.#exec("SELECT 1 FROM records_invocations WHERE id = ?", id).toArray().length > 0;
  }

  invocation(row: Invocation): void {
    const approval = row.approval ?? null;
    if (approval !== null && row.outcome === "denied") {
      const folded = this.#exec(
        `UPDATE records_invocations
           SET outcome = 'denied', duration_ms = MAX(0, ? - started_at),
               error_tag = coalesce(?, error_tag), error_message = coalesce(?, error_message)
         WHERE approval = ? AND outcome = 'awaiting_approval' RETURNING 1`,
        row.startedAt,
        row.errorTag === null ? null : clip(row.errorTag, 200),
        row.errorMessage === null ? null : clip(row.errorMessage, WRITE_LIMITS.errorMessageChars),
        approval,
      ).toArray();
      if (folded.length > 0) return;
    }
    this.#insertInvocation(row);
    this.#closeApproval(row);
  }

  finish(row: Invocation): void {
    this.#insertInvocation(row, "finish");
    this.#closeApproval(row);
  }

  #closeApproval(row: Invocation): void {
    const approval = row.approval ?? null;
    if (approval !== null && row.outcome !== "awaiting_approval" && row.outcome !== "denied")
      this.#exec(
        `UPDATE records_invocations
           SET outcome = 'approved', duration_ms = MAX(0, ? - started_at)
         WHERE approval = ? AND outcome = 'awaiting_approval' AND id != ?`,
        row.startedAt,
        approval,
        row.id,
      );
  }

  #insertInvocation(row: Invocation, write: "replace" | "finish" = "replace"): void {
    const open = row.outcome === "running" || row.outcome === "awaiting_approval";
    // external: Cloudflare bills every row a statement reads. The sweeps find open calls in the (start, started_at) index as rows with no start, so an open call is always stored without one.
    const start = open ? null : (row.start ?? null);
    this.#exec(
      `INSERT ${write === "replace" ? "OR REPLACE " : ""}INTO records_invocations
        (id, kind, name, via, caller_user, caller_org, reference, trace_id, version, started_at,
         duration_ms, outcome, status_code, error_tag, error_message, bytes_out, approval, start,
         start_ms, page_install_ms, page_build_ms, defect, reasons, cpu_ms, wall_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         (SELECT cpu_ms FROM records_invocations WHERE id = ?),
         (SELECT wall_ms FROM records_invocations WHERE id = ?))
       ${write === "finish" ? FINISH_KEEPS_INDEXES : ""}`,
      row.id,
      row.kind,
      row.name,
      row.via,
      row.callerUser,
      row.callerOrg,
      row.reference,
      row.traceId,
      row.version,
      row.startedAt,
      Math.max(0, Math.round(row.durationMs)),
      row.outcome,
      row.statusCode,
      clip(row.errorTag, 200),
      clip(row.errorMessage, WRITE_LIMITS.errorMessageChars),
      row.bytesOut,
      row.approval ?? null,
      start,
      start === "cold" && row.startMs !== null && row.startMs !== undefined
        ? Math.max(0, Math.round(row.startMs))
        : null,
      row.page === null || row.page === undefined
        ? null
        : Math.max(0, Math.round(row.page.installMs)),
      row.page === null || row.page === undefined
        ? null
        : Math.max(0, Math.round(row.page.buildMs)),
      json(row.defect),
      row.reasons === null || row.reasons === undefined ? null : JSON.stringify(row.reasons),
      row.id,
      row.id,
    );
    if (row.outcome === "running")
      this.#runningSweptTo = Math.min(this.#runningSweptTo, row.startedAt);
    if (row.outcome === "awaiting_approval")
      this.#approvalsSweptTo = Math.min(this.#approvalsSweptTo, row.startedAt);
  }

  #invocationOf(row: Record<string, unknown>): Invocation {
    return { ...invocationOf(row), measured: this.#measuresUsage };
  }

  undelivered(invocation: string, status: number, now: number): boolean {
    const ran =
      this.#exec(
        "SELECT 1 FROM records_invocations WHERE id = ? AND outcome IN ('ok', 'tool_error')",
        invocation,
      ).toArray().length > 0;
    this.#exec(
      `UPDATE records_invocations SET outcome = 'undelivered', error_tag = 'AnswerNotDelivered',
         error_message = ?, status_code = coalesce(status_code, ?),
         duration_ms = CASE WHEN outcome = 'running' THEN MAX(0, ? - started_at) ELSE duration_ms END
       WHERE id = ? AND outcome IN ('running', 'ok', 'tool_error')`,
      `The app answered (HTTP ${status}), but the answer did not reach the caller.`,
      status,
      now,
      invocation,
    );
    return ran;
  }

  answered(
    invocation: string,
    outcome: "ok" | "tool_error",
    status: number,
    durationMs: number,
  ): boolean {
    return (
      this.#exec(
        `UPDATE records_invocations SET outcome = ?, status_code = ?, duration_ms = ?
         WHERE id = ? AND outcome = 'running' RETURNING 1`,
        outcome,
        status,
        Math.max(0, Math.round(durationMs)),
        invocation,
      ).toArray().length > 0
    );
  }

  closeExpiredApprovals(now: number, lifetimeMs: number): void {
    const before = now - lifetimeMs;
    this.#exec(
      `UPDATE records_invocations
         SET outcome = 'denied', error_tag = 'ApprovalExpired', error_message = ?,
             duration_ms = MAX(0, ? - started_at)
       WHERE start IS NULL AND outcome = 'awaiting_approval'
         AND started_at >= ? AND started_at < ?`,
      APPROVAL_EXPIRED,
      now,
      this.#approvalsSweptTo,
      before,
    );
    this.#approvalsSweptTo = before;
  }

  closeUnanswered(now: number, firstResponseCeilingMs: number): void {
    const before = now - firstResponseCeilingMs;
    this.#exec(
      `UPDATE records_invocations
         SET outcome = 'unknown', error_tag = 'OutcomeUnknown', error_message = ?,
             duration_ms = MAX(0, ? - started_at)
       WHERE start IS NULL AND outcome = 'running' AND status_code IS NULL
         AND started_at >= ? AND started_at < ?`,
      OUTCOME_UNKNOWN,
      now,
      this.#runningSweptTo,
      before,
    );
    this.#runningSweptTo = before;
  }

  usage(usage: Usage): boolean {
    const cpuMs = Math.max(0, Math.round(usage.cpuMs));
    const wallMs = Math.max(0, Math.round(usage.wallMs));
    const updated =
      usage.outcome === "exceededCpu"
        ? this.#exec(
            `UPDATE records_invocations SET cpu_ms = ?, wall_ms = ?, outcome = 'crashed',
               error_tag = 'CpuLimitExceeded', error_message = ? WHERE id = ? RETURNING 1`,
            cpuMs,
            wallMs,
            clip(
              [
                usage.message,
                usage.exception === undefined ? undefined : `The platform said: ${usage.exception}`,
              ]
                .filter((part) => part !== undefined && part !== "")
                .join(" ") || null,
              WRITE_LIMITS.errorMessageChars,
            ),
            usage.invocation,
          )
        : this.#exec(
            "UPDATE records_invocations SET cpu_ms = ?, wall_ms = ? WHERE id = ? RETURNING 1",
            cpuMs,
            wallMs,
            usage.invocation,
          );
    return updated.toArray().length > 0;
  }

  countUsage(at: number, cpuMs: number, wallMs: number): void {
    this.#exec(
      `INSERT INTO records_usage_days (day, cpu_ms, wall_ms, events) VALUES (?, ?, ?, 1)
       ON CONFLICT (day) DO UPDATE SET cpu_ms = cpu_ms + excluded.cpu_ms,
         wall_ms = wall_ms + excluded.wall_ms, events = events + 1`,
      new Date(at).toISOString().slice(0, 10),
      Math.max(0, Math.round(cpuMs)),
      Math.max(0, Math.round(wallMs)),
    );
  }

  usageToday(): UsageToday {
    const day = new Date(this.#now()).toISOString().slice(0, 10);
    const row = this.#exec(
      "SELECT cpu_ms, wall_ms, events FROM records_usage_days WHERE day = ?",
      day,
    ).toArray()[0];
    return {
      day,
      measured: this.#measuresUsage,
      cpuMs: row === undefined ? 0 : Number(row.cpu_ms),
      wallMs: row === undefined ? 0 : Number(row.wall_ms),
      calls: row === undefined ? 0 : Number(row.events),
    };
  }

  runUsage(key: string): RunUsage {
    const row = this.#exec(
      `SELECT coalesce(sum(cpu_ms), 0) AS cpu, coalesce(sum(wall_ms), 0) AS wall, count(cpu_ms) AS wakes
       FROM records_invocations WHERE cpu_ms IS NOT NULL AND trace_id IN (
         SELECT trace_id FROM records_steps WHERE run = ? AND trace_id IS NOT NULL
         UNION SELECT trace_id FROM records_runs WHERE run = ? AND trace_id IS NOT NULL)`,
      key,
      key,
    ).one();
    return {
      measured: this.#measuresUsage,
      cpuMs: Number(row.cpu),
      wallMs: Number(row.wall),
      wakes: Number(row.wakes),
    };
  }

  ingest(batch: TelemetryBatch, context: IngestContext): void {
    this.#storage.transactionSync(() => {
      this.#traces(batch, context);
      for (const update of batch.runs ?? []) this.#run(update, context);
      for (const step of batch.steps ?? []) this.#step(step, context);
      if ((batch.dropped ?? 0) > 0) {
        this.#traceRow(
          `dropped-${this.#now()}-${crypto.randomUUID()}`,
          [],
          [
            {
              time: this.#now(),
              level: "Warn",
              message: [`The app dropped ${batch.dropped} records: its buffer was full.`],
              annotations: { "executor.records": "dropped" },
              traceId: null,
              spanId: null,
            },
          ],
          context,
        );
      }
    });
  }

  #traces(batch: TelemetryBatch, context: IngestContext) {
    const spans = new Map<string, Array<SpanRecord>>();
    const logs = new Map<string, Array<LogRecord>>();
    for (const span of batch.spans) {
      if (isListAnnouncement(span)) continue;
      const list = spans.get(span.traceId) ?? [];
      list.push(span);
      spans.set(span.traceId, list);
    }
    let untraced: string | undefined;
    for (const log of batch.logs) {
      const key = log.traceId ?? (untraced ??= `untraced-${this.#now()}-${crypto.randomUUID()}`);
      const list = logs.get(key) ?? [];
      list.push(log);
      logs.set(key, list);
    }
    for (const traceId of new Set([...spans.keys(), ...logs.keys()])) {
      const all = spans.get(traceId) ?? [];
      const lines = logs.get(traceId) ?? [];
      if (all.length <= WRITE_LIMITS.spansPerRow) {
        this.#traceRow(traceId, all, lines, context);
        continue;
      }
      for (let i = 0; i < all.length; i += WRITE_LIMITS.spansPerRow) {
        this.#traceRow(
          traceId,
          all.slice(i, i + WRITE_LIMITS.spansPerRow),
          i === 0 ? lines : [],
          context,
        );
      }
    }
  }

  #traceRow(
    traceId: string,
    spans: ReadonlyArray<SpanRecord>,
    logs: ReadonlyArray<LogRecord>,
    context: IngestContext,
  ) {
    const ids = new Set(spans.map((span) => span.spanId));
    const root =
      spans.find((span) => span.parentSpanId === null || !ids.has(span.parentSpanId)) ?? spans[0];
    const starts = [
      ...spans.map((span) => nanosToMs(span.startTime)),
      ...logs.map((log) => log.time),
    ];
    const ends = [...spans.map((span) => nanosToMs(span.endTime)), ...logs.map((log) => log.time)];
    const startedAt = starts.length === 0 ? this.#now() : Math.min(...starts);
    const endedAt = ends.length === 0 ? startedAt : Math.max(...ends);
    const status =
      spans.some((span) => span.status === "error") ||
      logs.some((log) => log.level === "Error" || log.level === "Fatal")
        ? "error"
        : "ok";
    const part = Number(
      this.#exec(
        "SELECT coalesce(max(part), 0) + 1 AS p FROM records_traces WHERE trace_id = ?",
        traceId,
      ).one().p,
    );
    this.#exec(
      `INSERT INTO records_traces
        (trace_id, part, invocation, version, root, started_at, duration_ms, status, span_count, log_count, spans, logs)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      traceId,
      part,
      context.invocation ?? null,
      context.version,
      root?.name ?? null,
      startedAt,
      endedAt - startedAt,
      status,
      spans.length,
      logs.length,
      JSON.stringify(spans),
      JSON.stringify(logs),
    );
  }

  #run(update: RunUpdate, context: IngestContext) {
    const key = runKey(update.run);
    if (update.stateCleared === true) {
      this.#exec(
        "UPDATE records_runs SET state_cleared_at = coalesce(state_cleared_at, ?) WHERE run = ?",
        update.time,
        key,
      );
      return;
    }
    const existing = this.#exec(
      "SELECT status, generation FROM records_runs WHERE run = ?",
      key,
    ).toArray()[0];
    const terminal = TERMINAL.has(update.status);
    const running = update.status === "running" ? 1 : 0;
    if (existing === undefined) {
      const caller =
        update.traceId === null || update.traceId === undefined
          ? null
          : (this.#exec(
              "SELECT caller_user FROM records_invocations WHERE trace_id = ? LIMIT 1",
              update.traceId,
            ).toArray()[0]?.caller_user ?? null);
      this.#exec(
        `INSERT INTO records_runs
          (run, kind, name, execution_id, slot, status, payload, caller_user, for_user, started_at, updated_at, ended_at,
           wake_at, executions, generation, version_started, version_last, error, trace_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        key,
        update.run.kind,
        update.run.kind === "workflow" ? update.run.workflow : update.run.job,
        update.run.kind === "workflow" ? update.run.executionId : null,
        update.run.kind === "scheduled" ? update.run.slot : null,
        update.status,
        boundedPayload(update.payload),
        caller,
        forUserOf(update.forUser),
        update.time,
        update.time,
        terminal ? update.time : null,
        update.wakeAt ?? null,
        running,
        context.version,
        context.version,
        json(update.error),
        update.traceId ?? null,
      );
      return;
    }
    this.#exec(
      `UPDATE records_runs SET
         payload = coalesce(payload, ?),
         for_user = coalesce(for_user, ?),
         trace_id = coalesce(trace_id, ?)
       WHERE run = ?`,
      boundedPayload(update.payload),
      forUserOf(update.forUser),
      update.traceId ?? null,
      key,
    );
    const restarted =
      TERMINAL.has(existing.status as RunStatus) && update.status === "running" ? 1 : 0;
    this.#exec(
      `UPDATE records_runs SET
         status = ?,
         updated_at = ?,
         ended_at = CASE WHEN ? THEN ? WHEN ? THEN NULL ELSE ended_at END,
         wake_at = ?,
         executions = executions + ?,
         generation = generation + ?,
         version_last = coalesce(?, version_last),
         error = CASE WHEN ? THEN ? WHEN ? THEN NULL ELSE error END,
         payload = coalesce(payload, ?),
         for_user = coalesce(for_user, ?),
         trace_id = CASE WHEN ? AND ? IS NOT NULL THEN ? ELSE coalesce(trace_id, ?) END
       WHERE run = ? AND updated_at <= ?`,
      update.status,
      update.time,
      terminal ? 1 : 0,
      update.time,
      restarted,
      update.status === "sleeping" ? (update.wakeAt ?? null) : null,
      running,
      restarted,
      context.version,
      update.error !== undefined ? 1 : 0,
      json(update.error),
      restarted,
      boundedPayload(update.payload),
      forUserOf(update.forUser),
      restarted,
      update.traceId ?? null,
      update.traceId ?? null,
      update.traceId ?? null,
      key,
      update.time,
    );
  }

  #step(step: StepAttempt, context: IngestContext) {
    const key = runKey({
      kind: "workflow",
      workflow: step.run.workflow,
      executionId: step.run.executionId,
    });
    const generation = Number(
      this.#exec("SELECT generation FROM records_runs WHERE run = ?", key).toArray()[0]
        ?.generation ?? 1,
    );
    this.#exec(
      `INSERT OR REPLACE INTO records_steps
        (run, generation, step, attempt, started_at, status, replayed, duration_ms, error, version, trace_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      key,
      generation,
      step.step,
      step.attempt,
      step.startTime,
      step.status,
      step.replayed ? 1 : 0,
      Math.max(0, Math.round(step.durationMs)),
      json(step.error),
      context.version,
      step.traceId,
    );
  }

  prune(budget = 500): { readonly deleted: number; readonly more: boolean } {
    const now = this.#now();
    let left = budget;
    const take = (query: string, ...bindings: Array<unknown>) => {
      if (left <= 0) return [] as Array<Record<string, unknown>>;
      const rows = this.#exec(query, ...bindings, left).toArray();
      left -= rows.length;
      return rows;
    };
    const tombstone = (
      kind: Removed["kind"],
      rows: ReadonlyArray<Record<string, unknown>>,
      reason: RemovalReason,
    ) => {
      for (const row of rows)
        this.#exec(
          `INSERT OR IGNORE INTO records_removed (kind, id, ended_at, removed_at, reason) VALUES (?, ?, ?, ?, ?)`,
          kind,
          String(row.id),
          row.ended_at === null || row.ended_at === undefined ? null : Number(row.ended_at),
          now,
          reason,
        );
    };
    const trimmed = (kind: "calls" | "traces" | "runs", count: number) => {
      if (count === 0) return;
      this.#exec(
        `INSERT INTO records_trims (kind, removed, last_at) VALUES (?, ?, ?)
         ON CONFLICT (kind) DO UPDATE SET removed = removed + excluded.removed, last_at = excluded.last_at`,
        kind,
        count,
        now,
      );
    };
    take(
      `DELETE FROM records_invocations WHERE rowid IN (SELECT rowid FROM records_invocations
         WHERE started_at < ? AND (outcome IN ('ok', 'tool_error') OR started_at < ?) ORDER BY started_at LIMIT ?)
       RETURNING 1`,
      now - RETENTION.callsMs,
      now - RETENTION.failedMs,
    );
    tombstone(
      "trace",
      take(
        `DELETE FROM records_traces WHERE rowid IN (SELECT rowid FROM records_traces
           WHERE started_at < ? AND ((status = 'ok' AND NOT EXISTS (SELECT 1 FROM records_invocations i WHERE i.trace_id = records_traces.trace_id AND i.outcome NOT IN ('ok', 'running'))) OR started_at < ?) ORDER BY started_at LIMIT ?)
         RETURNING trace_id AS id, started_at + duration_ms AS ended_at`,
        now - RETENTION.callsMs,
        now - RETENTION.failedMs,
      ),
      "period",
    );
    take(
      `DELETE FROM records_steps WHERE rowid IN (SELECT s.rowid FROM records_steps s
         JOIN records_runs r ON r.run = s.run WHERE r.ended_at IS NOT NULL AND r.ended_at < ? LIMIT ?)
       RETURNING 1`,
      now - RETENTION.runsMs,
    );
    tombstone(
      "run",
      take(
        `DELETE FROM records_runs WHERE rowid IN (SELECT rowid FROM records_runs
           WHERE ended_at IS NOT NULL AND ended_at < ?
             AND NOT EXISTS (SELECT 1 FROM records_steps s WHERE s.run = records_runs.run)
           ORDER BY ended_at LIMIT ?)
         RETURNING run AS id, kind, ended_at`,
        now - RETENTION.runsMs,
      ).filter((row) => row.kind === "workflow"),
      "period",
    );
    take(
      `DELETE FROM records_removed WHERE rowid IN (SELECT rowid FROM records_removed
         WHERE removed_at < ? ORDER BY removed_at LIMIT ?) RETURNING 1`,
      now - RETENTION.removedMs,
    );
    const over = () => this.#storage.sql.databaseSize > this.#maxBytes;
    let trimmable = true;
    const begun = this.#begunBatch();
    let unfinished = begun ?? [];
    this.#countingRows((used) => {
      const spent = () =>
        used().read >= CAP_TRIM_ROWS_READ || used().written >= CAP_TRIM_ROWS_WRITTEN;
      const removeParts = (table: "records_steps" | "records_traces", key: string, id: string) => {
        for (;;) {
          const removed = this.#exec(
            `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${key} = ? LIMIT ?) RETURNING 1`,
            id,
            CAP_TRIM_PARTS,
          ).toArray().length;
          if (removed < CAP_TRIM_PARTS) return true;
          if (spent()) return false;
        }
      };
      const remove = (item: Trimmable) => {
        switch (item.kind) {
          case "call":
            this.#exec("DELETE FROM records_invocations WHERE id = ?", item.id);
            return true;
          case "trace":
            return removeParts("records_traces", "trace_id", item.id);
          case "run":
            if (!removeParts("records_steps", "run", item.id)) return false;
            this.#exec("DELETE FROM records_runs WHERE run = ?", item.id);
            return true;
        }
      };
      while (trimmable && (unfinished.length > 0 || over()) && !spent()) {
        if (unfinished.length === 0) {
          const batch = this.#endedTrimmable(false, CAP_TRIM_BATCH);
          unfinished = batch.length > 0 ? batch : this.#endedTrimmable(true, CAP_TRIM_BATCH);
        }
        trimmable = unfinished.length > 0;
        const removed: Array<Trimmable> = [];
        for (const item of unfinished) {
          if ((removed.length > 0 && spent()) || !remove(item)) break;
          removed.push(item);
        }
        unfinished = unfinished.slice(removed.length);
        const ended = (kind: Trimmable["kind"]) => removed.filter((item) => item.kind === kind);
        const rows = (items: ReadonlyArray<Trimmable>) =>
          items.map((item) => ({ id: item.id, ended_at: item.at }));
        tombstone("trace", rows(ended("trace")), "cap");
        tombstone("run", rows(ended("run")), "cap");
        trimmed("calls", ended("call").length);
        trimmed("traces", ended("trace").length);
        trimmed("runs", ended("run").length);
      }
    });
    if (begun !== undefined || unfinished.length > 0) this.#leaveBatch(unfinished, now);
    // external: Cloudflare bills every row a statement reads, so this finds the cut from the newest rowid instead of walking the rows it keeps. SQLite numbers each new row one above the highest, so rowids here follow the order of removal.
    this.#exec(
      "DELETE FROM records_removed WHERE rowid <= (SELECT max(rowid) FROM records_removed) - ?",
      this.#tombstoneLimit,
    );
    return {
      deleted: budget - left,
      more: left <= 0 || (trimmable && (unfinished.length > 0 || over())),
    };
  }

  #begunBatch(): ReadonlyArray<Trimmable> | undefined {
    const row = this.#exec(
      "SELECT kind FROM records_trims WHERE kind > ? AND kind < ?",
      UNFINISHED_BATCH,
      `${UNFINISHED_BATCH}~`,
    ).toArray()[0];
    if (row === undefined) return undefined;
    const left = JSON.parse(
      String(row.kind).slice(UNFINISHED_BATCH.length),
    ) as ReadonlyArray<Trimmable>;
    return left.filter((item) => this.#unchanged(item));
  }

  #unchanged(item: Trimmable): boolean {
    switch (item.kind) {
      case "call":
        return (
          this.#exec(
            "SELECT 1 FROM records_invocations WHERE id = ? AND started_at + duration_ms = ? AND outcome <> 'running'",
            item.id,
            item.at,
          ).toArray().length > 0
        );
      case "run":
        return (
          this.#exec(
            "SELECT 1 FROM records_runs WHERE run = ? AND ended_at = ?",
            item.id,
            item.at,
          ).toArray().length > 0
        );
      case "trace":
        return (
          this.#exec(
            `SELECT 1 FROM records_invocations WHERE trace_id = ? AND outcome = 'running'
             UNION ALL SELECT 1 FROM records_runs WHERE trace_id = ? AND ended_at IS NULL`,
            item.id,
            item.id,
          ).toArray().length === 0
        );
    }
  }

  #leaveBatch(left: ReadonlyArray<Trimmable>, now: number) {
    this.#exec(
      "DELETE FROM records_trims WHERE kind > ? AND kind < ?",
      UNFINISHED_BATCH,
      `${UNFINISHED_BATCH}~`,
    );
    if (left.length > 0)
      this.#exec(
        "INSERT INTO records_trims (kind, removed, last_at) VALUES (?, ?, ?)",
        `${UNFINISHED_BATCH}${JSON.stringify(left)}`,
        left.length,
        now,
      );
  }

  get #tombstoneLimit(): number {
    return Math.max(
      1,
      Math.floor(this.#maxBytes / TOMBSTONE_SHARE_OF_CAP / MEASURED_TOMBSTONE_BYTES),
    );
  }

  #endedTrimmable(failures: boolean, limit: number): ReadonlyArray<Trimmable> {
    const not = failures ? "NOT " : "";
    const rows = [
      ...this.#exec(
        `SELECT 'call' AS kind, id, started_at + duration_ms AS at FROM records_invocations
         WHERE ${failures ? "outcome NOT IN ('ok', 'running')" : "outcome = 'ok'"}
         ORDER BY started_at LIMIT ?`,
        limit,
      ).toArray(),
      ...this.#exec(
        `SELECT 'trace' AS kind, trace_id AS id, max(started_at + duration_ms) AS at FROM records_traces t
         WHERE trace_id IN (SELECT trace_id FROM records_traces t
           WHERE ${not}(t.status = 'ok' AND NOT EXISTS (SELECT 1 FROM records_invocations i WHERE i.trace_id = t.trace_id AND i.outcome NOT IN ('ok', 'running')))
             AND NOT EXISTS (SELECT 1 FROM records_invocations i WHERE i.trace_id = t.trace_id AND i.outcome = 'running')
             AND t.trace_id NOT IN (SELECT trace_id FROM records_runs WHERE ended_at IS NULL AND trace_id IS NOT NULL)
           ORDER BY started_at LIMIT ?)
         GROUP BY trace_id`,
        limit,
      ).toArray(),
      ...this.#exec(
        `SELECT 'run' AS kind, run AS id, ended_at AS at FROM records_runs
         WHERE ended_at IS NOT NULL AND ${failures ? "status = 'failed'" : "status <> 'failed'"}
         ORDER BY ended_at LIMIT ?`,
        limit,
      ).toArray(),
    ];
    return rows
      .map((row) => ({
        kind: row.kind as Trimmable["kind"],
        id: String(row.id),
        at: Number(row.at),
      }))
      .sort((a, b) => a.at - b.at)
      .slice(0, limit);
  }

  removed(kind: Removed["kind"], id: string): Removed | undefined {
    const row = this.#exec(
      "SELECT kind, id, ended_at, removed_at, reason FROM records_removed WHERE kind = ? AND id = ?",
      kind,
      id,
    ).toArray()[0];
    if (row === undefined) return undefined;
    return {
      kind,
      id,
      endedAt: row.ended_at === null ? null : Number(row.ended_at),
      removedAt: Number(row.removed_at),
      reason: row.reason as RemovalReason,
    };
  }

  trims(): Trims {
    const counts = Object.fromEntries(
      this.#exec("SELECT kind, removed, last_at FROM records_trims")
        .toArray()
        .map((row) => [
          String(row.kind),
          { removed: Number(row.removed), lastAt: Number(row.last_at) },
        ]),
    ) as Record<string, { readonly removed: number; readonly lastAt: number } | undefined>;
    const oldest = (table: string, column = "started_at") => {
      const value = this.#exec(`SELECT min(${column}) AS at FROM ${table}`).toArray()[0]?.at;
      return value === null || value === undefined ? null : Number(value);
    };
    const lastAt = Math.max(
      counts.calls?.lastAt ?? 0,
      counts.traces?.lastAt ?? 0,
      counts.runs?.lastAt ?? 0,
    );
    const bytes = this.#storage.sql.databaseSize;
    return {
      bytes,
      capBytes: this.#maxBytes,
      calls: counts.calls?.removed ?? 0,
      traces: counts.traces?.removed ?? 0,
      runs: counts.runs?.removed ?? 0,
      lastAt: lastAt === 0 ? null : lastAt,
      oldestCall: oldest("records_invocations"),
      oldestTrace: oldest("records_traces"),
      oldestRun: oldest("records_runs", "ended_at"),
      nothingLeftToTrim:
        bytes > this.#maxBytes &&
        this.#endedTrimmable(false, 1).length === 0 &&
        this.#endedTrimmable(true, 1).length === 0,
    };
  }

  calls(filter: CallsFilter = {}): ReadonlyArray<Invocation> {
    const where: Array<string> = [];
    const bindings: Array<unknown> = [];
    const add = (clause: string, ...values: Array<unknown>) => {
      where.push(clause);
      bindings.push(...values);
    };
    if (filter.since !== undefined) add("started_at >= ?", filter.since);
    if (filter.until !== undefined) add("started_at < ?", filter.until);
    if (filter.before !== undefined) add("started_at < ?", filter.before);
    if (filter.kind !== undefined) add("kind = ?", filter.kind);
    if (filter.outcome === "failed")
      add("outcome IN ('tool_error', 'error', 'crashed', 'cut_off', 'refused', 'undelivered')");
    else if (filter.outcome !== undefined) add("outcome = ?", filter.outcome);
    if (filter.name !== undefined) add("name = ?", filter.name);
    if (filter.callerUser !== undefined) add("caller_user = ?", filter.callerUser);
    if (filter.approval !== undefined) add("approval = ?", filter.approval);
    if (filter.reference !== undefined) add("reference = ?", filter.reference);
    if (filter.start !== undefined) add("start = ?", filter.start);
    const limit = Math.min(Math.max(1, filter.limit ?? READ_LIMITS.pageSize), READ_LIMITS.pageSize);
    return this.#exec(
      `SELECT * FROM records_invocations ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
       ORDER BY started_at DESC LIMIT ?`,
      ...bindings,
      limit,
    )
      .toArray()
      .map((row) => this.#invocationOf(row));
  }

  runs(filter: RunsFilter = {}): ReadonlyArray<RunRow> {
    const where: Array<string> = [];
    const bindings: Array<unknown> = [];
    const add = (clause: string, ...values: Array<unknown>) => {
      where.push(clause);
      bindings.push(...values);
    };
    if (filter.kind !== undefined) add("kind = ?", filter.kind);
    if (filter.name !== undefined) add("name = ?", filter.name);
    if (filter.status !== undefined) add("status = ?", filter.status);
    if (filter.since !== undefined) add("updated_at >= ?", filter.since);
    if (filter.before !== undefined) add("updated_at < ?", filter.before);
    if (filter.callerUser !== undefined) add("caller_user = ?", filter.callerUser);
    if (filter.forUser !== undefined) add("for_user = ?", filter.forUser);
    if (filter.readableBy !== undefined)
      add("(caller_user = ? OR for_user = ?)", filter.readableBy, filter.readableBy);
    const limit = Math.min(Math.max(1, filter.limit ?? READ_LIMITS.pageSize), READ_LIMITS.pageSize);
    return this.#exec(
      `SELECT * FROM records_runs ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
       ORDER BY updated_at DESC LIMIT ?`,
      ...bindings,
      limit,
    )
      .toArray()
      .map(runOf);
  }

  run(run: RunRef | string):
    | {
        readonly run: RunRow;
        readonly steps: ReadonlyArray<StepSummary>;
        readonly usage: RunUsage;
      }
    | undefined {
    const key = typeof run === "string" ? run : runKey(run);
    const row = this.#exec("SELECT * FROM records_runs WHERE run = ?", key).toArray()[0];
    if (row === undefined) return undefined;
    const steps = this.#exec(
      `SELECT step, generation,
         sum(1 - replayed) AS attempts,
         sum(replayed) AS replays,
         min(started_at) AS first_at,
         max(started_at + duration_ms) AS last_at,
         sum(duration_ms) AS duration_ms
       FROM records_steps WHERE run = ? GROUP BY step, generation ORDER BY generation, first_at`,
      key,
    ).toArray();
    const last = (step: string, generation: number) =>
      this.#exec(
        `SELECT status, error, version, trace_id FROM records_steps WHERE run = ? AND step = ? AND generation = ?
         ORDER BY replayed ASC, started_at DESC, attempt DESC LIMIT 1`,
        key,
        step,
        generation,
      ).one();
    return {
      run: runOf(row),
      steps: steps.map((step) => {
        const latest = last(String(step.step), Number(step.generation));
        return {
          step: String(step.step),
          generation: Number(step.generation),
          attempts: Number(step.attempts),
          replays: Number(step.replays),
          status: latest.status as StepSummary["status"],
          firstAt: Number(step.first_at),
          lastAt: Number(step.last_at),
          durationMs: Number(step.duration_ms),
          version: (latest.version as string | null) ?? null,
          error: parse(latest.error) as RecordedError | null,
          trace: (latest.trace_id as string | null) ?? null,
        };
      }),
      usage: this.runUsage(key),
    };
  }

  trace(
    traceId: string,
    options: { readonly span?: string | undefined; readonly full?: boolean | undefined } = {},
  ): TraceView | undefined {
    const rows = this.#exec(
      "SELECT spans, logs FROM records_traces WHERE trace_id = ? ORDER BY part",
      traceId,
    ).toArray();
    const call = this.#exec(
      "SELECT * FROM records_invocations WHERE trace_id = ? ORDER BY started_at LIMIT 1",
      traceId,
    ).toArray()[0];
    if (rows.length === 0 && (call === undefined || this.removed("trace", traceId) !== undefined))
      return undefined;
    const seenSpans = new Set<string>();
    let spans = rows
      .flatMap((row) => parse(row.spans) as Array<SpanRecord>)
      .filter((span) => {
        if (seenSpans.has(span.spanId)) return false;
        seenSpans.add(span.spanId);
        return true;
      });
    const seenLogs = new Set<string>();
    let logs = rows
      .flatMap((row) => parse(row.logs) as Array<LogRecord>)
      .filter((log) => {
        const key = JSON.stringify(log);
        if (seenLogs.has(key)) return false;
        seenLogs.add(key);
        return true;
      });
    let focused = false;
    if (options.span !== undefined) {
      const top =
        spans.find((span) => span.name === options.span && span.status === "error") ??
        spans.find((span) => span.name === options.span);
      if (top !== undefined) {
        const keep = new Set([top.spanId]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const span of spans) {
            if (
              span.parentSpanId !== null &&
              keep.has(span.parentSpanId) &&
              !keep.has(span.spanId)
            ) {
              keep.add(span.spanId);
              grew = true;
            }
          }
        }
        spans = spans.filter((span) => keep.has(span.spanId));
        logs = logs.filter((log) => log.spanId !== null && keep.has(log.spanId));
        focused = true;
      }
    }
    spans.sort((a, b) =>
      BigInt(a.startTime) < BigInt(b.startTime)
        ? -1
        : BigInt(a.startTime) > BigInt(b.startTime)
          ? 1
          : 0,
    );
    const folded = fold(spans, logs, options.full === true);
    return {
      traceId,
      invocation: call === undefined ? null : this.#invocationOf(call),
      spans: folded.spans,
      logs: folded.logs,
      focused,
      folded: folded.folded,
    };
  }

  query(sql: string, params: ReadonlyArray<string | number | null> = []): Result<QueryResult> {
    const request: QueryRequest = {
      sql,
      params,
      maxRows: READ_LIMITS.maxRows,
      maxBytes: READ_LIMITS.maxBytes,
      maxCellChars: READ_LIMITS.maxCellChars,
    };
    return readOnlyQuery(this.#storage, request);
  }
}
