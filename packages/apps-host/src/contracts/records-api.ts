import { Schema } from "effect";
import type { HttpRouter } from "effect/http";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { AppId, AppNotFound, RequestRejection, StorageError } from "@executor-js/sdk/core";

export class RecordsAccessDenied extends Schema.TaggedError<RecordsAccessDenied>()(
  "RecordsAccessDenied",
  { message: Schema.String },
  { httpApiStatus: 403 },
) {}

const Time = Schema.String.annotate({ description: "An ISO 8601 time in UTC." });

export class RunNotFound extends Schema.TaggedError<RunNotFound>()(
  "RunNotFound",
  { run: Schema.String, message: Schema.String },
  { httpApiStatus: 404 },
) {}

export class RunCleanedUp extends Schema.TaggedError<RunCleanedUp>()(
  "RunCleanedUp",
  { run: Schema.String, message: Schema.String },
  { httpApiStatus: 410 },
) {}

export class TraceCleanedUp extends Schema.TaggedError<TraceCleanedUp>()(
  "TraceCleanedUp",
  { trace: Schema.String, message: Schema.String },
  { httpApiStatus: 410 },
) {}

export class TraceNotFound extends Schema.TaggedError<TraceNotFound>()(
  "TraceNotFound",
  { trace: Schema.String, message: Schema.String },
  { httpApiStatus: 404 },
) {}

export class QueryRejected extends Schema.TaggedError<QueryRejected>()(
  "QueryRejected",
  { reason: Schema.Literals(["QueryRefused", "QueryFailed"]), message: Schema.String },
  { httpApiStatus: 400 },
) {}

export class RunControlFailed extends Schema.TaggedError<RunControlFailed>()(
  "RunControlFailed",
  { run: Schema.String, reason: Schema.String, message: Schema.String },
  { httpApiStatus: 409 },
) {}

export class AppUnavailable extends Schema.TaggedError<AppUnavailable>()(
  "AppUnavailable",
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}

export class AppDatabaseFull extends Schema.TaggedError<AppDatabaseFull>()(
  "DatabaseFull",
  { message: Schema.String },
  { httpApiStatus: 507 },
) {}

export class RecordsNotKept extends Schema.TaggedError<RecordsNotKept>()(
  "RecordsNotKept",
  { app: Schema.String, message: Schema.String },
  { httpApiStatus: 409 },
) {}

export const recordsErrors = [
  StorageError,
  AppNotFound,
  RecordsAccessDenied,
  RunNotFound,
  RunCleanedUp,
  TraceNotFound,
  TraceCleanedUp,
  QueryRejected,
  RunControlFailed,
  AppUnavailable,
  AppDatabaseFull,
  RecordsNotKept,
] as const;

export const RecordedErrorView = Schema.Struct({
  tag: Schema.NullOr(Schema.String).annotate({ description: "The error's `_tag` or class name." }),
  message: Schema.String,
  detail: Schema.Unknown.annotate({ description: "The error's own fields, when it has any." }),
});

export const RunStatus = Schema.Literals([
  "running",
  "sleeping",
  "waiting",
  "suspended",
  "cancelling",
  "parked",
  "retrying",
  "skipped",
  "failed",
  "completed",
  "cancelled",
]).annotate({
  description:
    "running: executing now. sleeping: a workflow waiting on a durable clock until wakeAt. waiting: a workflow waiting on something else. suspended: a workflow that failed with SuspendOnFailure. cancelling: a cancel was sent; the run ends cancelled, or completed or failed if it ended first. parked: stored for a workflow or job this version no longer registers; its error names what it waits for, and it resumes when a version registers that again. retrying: a scheduled run that failed; Effect delivers the same slot again until it is a day old. skipped: a scheduled slot dropped for being too old. failed, completed, cancelled: ended.",
});

export const RunSummary = Schema.Struct({
  run: Schema.String.annotate({
    description: "The run's id: pass it to appRuns.get, cancel and rerun.",
  }),
  kind: Schema.Literals(["workflow", "scheduled"]),
  name: Schema.String.annotate({ description: "The workflow's or the scheduled job's name." }),
  status: RunStatus,
  startedAt: Time,
  updatedAt: Time,
  endedAt: Schema.NullOr(Time),
  wakeAt: Schema.NullOr(Time),
  executions: Schema.Number.annotate({
    description:
      "How many times the body ran: for a workflow, once per wake; for a scheduled slot, once per delivery (a retrying slot counts each).",
  }),
  generation: Schema.Number.annotate({
    description: "1, plus one for each time the run was started over with appRuns.rerun.",
  }),
  payload: Schema.Unknown.annotate({
    description:
      "A workflow's payload as it was started (at most 4 KB; larger ones show only their size).",
  }),
  caller: Schema.NullOr(Schema.String).annotate({
    description: "The user whose call started the run, when known.",
  }),
  forUser: Schema.NullOr(Schema.String).annotate({
    description:
      "The member the app says this run is for (named with Session.RunsFor, or carried from the run or account hook that started it), or null. The app's word, apart from caller: a job's run has no caller but can be for a member.",
  }),
  versionStarted: Schema.NullOr(Schema.String),
  versionLast: Schema.NullOr(Schema.String),
  error: Schema.NullOr(RecordedErrorView),
  trace: Schema.NullOr(Schema.String).annotate({
    description:
      "The trace that started the run's latest generation (a rerun starts a new one): pass it to appRecords.trace. Each step names its own trace.",
  }),
  cleanedUp: Schema.NullOr(Schema.Struct({ stateAt: Time, recordUntil: Time })).annotate({
    description:
      "For an ended workflow run whose state the app has cleaned up from its database: since when (it can be read here but no longer run again), and until when this record is kept. Null otherwise.",
  }),
});

export const StepView = Schema.Struct({
  step: Schema.String,
  generation: Schema.Number,
  attempts: Schema.Number.annotate({ description: "Times the step really ran." }),
  replays: Schema.Number.annotate({
    description:
      "Times the engine handed back the step's stored result instead of running it (after a sleep or a resume). Not attempts.",
  }),
  status: Schema.Literals(["ok", "error", "suspended"]),
  firstAt: Time,
  lastAt: Time,
  durationMs: Schema.Number,
  version: Schema.NullOr(Schema.String),
  trace: Schema.NullOr(Schema.String).annotate({
    description:
      "The trace of this step's latest attempt in this generation; read it with appRecords.trace.",
  }),
  error: Schema.NullOr(RecordedErrorView),
});

const Measured = {
  cpuMs: Schema.NullOr(Schema.Number),
  wallMs: Schema.NullOr(Schema.Number),
  note: Schema.NullOr(Schema.String).annotate({
    description: "Why the figures are null: not measured on this host, or not arrived yet.",
  }),
};

export const CallUsage = Schema.Struct(Measured).annotate({
  description:
    "The app's CPU and wall time for this call, in milliseconds, as the platform measured them. Null when not measured: never read null as zero.",
});

export const RunDetail = Schema.Struct({
  ...RunSummary.fields,
  steps: Schema.Array(StepView),
  usage: Schema.Struct({ ...Measured, wakes: Schema.Number }).annotate({
    description:
      "The CPU and wall time of the calls and wakes this run ran in, summed; a step has no figure of its own, since one wake can run several steps.",
  }),
  actions: Schema.Array(Schema.Literals(["cancel", "rerun"])).annotate({
    description: "What appRuns.cancel and appRuns.rerun can do with this run now.",
  }),
});

export const CallView = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals([
    "tool",
    "mcp",
    "request",
    "wake",
    "migrate",
    "hook",
    "run-control",
    "query",
    "internal",
  ]),
  name: Schema.NullOr(Schema.String).annotate({
    description: "The tool's name, the request's path, or the method.",
  }),
  via: Schema.NullOr(Schema.String),
  caller: Schema.NullOr(Schema.String),
  reference: Schema.NullOr(Schema.String).annotate({
    description:
      "The Reference the caller's answer printed: the trace id of the request that made the call, shared by that request's other rows, such as its discovery.",
  }),
  trace: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  startedAt: Time,
  durationMs: Schema.Number,
  outcome: Schema.Literals([
    "ok",
    "tool_error",
    "error",
    "crashed",
    "cut_off",
    "refused",
    "awaiting_approval",
    "approved",
    "denied",
    "undelivered",
    "unknown",
    "running",
  ]).annotate({
    description:
      "running: the call has started and not ended yet; ok; undelivered: the app answered, but the answer did not reach the caller (the call ran); tool_error: the tool returned an error result; error: the app answered with a failure; crashed: the app's code threw or its isolate died; cut_off: Executor stopped the app (deploy, removal) while the call was open; unknown: the app host that ran the call was replaced before it recorded how the call ended, so whether it finished is not known (the caller's answer says what it got); refused: Executor did not call the app; awaiting_approval: the tool asks before it runs, and the call is still waiting for a person to approve it; approved: a person approved, after waiting durationMs, and the call that ran is the row that shares this approval; denied: the person said no, after waiting durationMs (it did not run). A call that was approved and ran is an ordinary row whose approval names the request.",
  }),
  approval: Schema.NullOr(Schema.String).annotate({
    description:
      "The approval request (apr_…) this call waited on, was denied by, or ran under. Rows that share it are one attempt.",
  }),
  reasons: Schema.NullOr(Schema.Array(Schema.String)).annotate({
    description:
      "For a wake: why the app host woke the app, as the app reported its work when the host decided (due: a job or message newly due; retrying, pending, workflow: work already in flight continuing). With via alarm, the wake counted against the hour's wakes; with via recheck, it continued work in flight. Null for other rows and for a deploy's first wake.",
  }),
  start: Schema.NullOr(Schema.Literals(["warm", "cold"])).annotate({
    description:
      "warm: the app was already loaded for this call; cold: this call loaded it. Null for rows that never reached the app.",
  }),
  startMs: Schema.NullOr(Schema.Number).annotate({
    description:
      "For a cold start, how long from loading the app to its first answer, in milliseconds. Null otherwise.",
  }),
  statusCode: Schema.NullOr(Schema.Number),
  page: Schema.NullOr(Schema.Struct({ installMs: Schema.Number, buildMs: Schema.Number })).annotate(
    {
      description:
        "On a page built row: how long the sandboxed builder took to install the page's packages and to run vite build, in milliseconds.",
    },
  ),
  defect: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      message: Schema.String,
      place: Schema.NullOr(Schema.String),
    }),
  ).annotate({
    description:
      'For a manager: the defect behind a call that answered only "internal server error" (its name, message and the first place in the app\'s own code). Null for anyone else, and for a call without one.',
  }),
  usage: CallUsage,
  error: Schema.NullOr(
    Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.NullOr(Schema.String) }),
  ),
});

export const SpanView = Schema.Struct({
  span: Schema.String,
  parent: Schema.NullOr(Schema.String),
  name: Schema.String,
  kind: Schema.String,
  startedAt: Time,
  durationMs: Schema.Number,
  status: Schema.Literals(["ok", "error", "interrupted"]),
  replayed: Schema.Boolean.annotate({
    description:
      "A workflow step that did not run again: on a wake the workflow replayed it and got its stored result back.",
  }),
  folded: Schema.Number.annotate({
    description:
      "How many of the workflow engine's own spans (clock scheduling, deferred results, the step's RPC) under this span are folded into it. Ask with full=true to see them.",
  }),
  attributes: Schema.Record(Schema.String, Schema.Unknown),
});

export const LogView = Schema.Struct({
  time: Time,
  level: Schema.String,
  message: Schema.String,
  span: Schema.NullOr(Schema.String),
  annotations: Schema.Record(Schema.String, Schema.Unknown),
});

export const TraceDetail = Schema.Struct({
  trace: Schema.String,
  call: Schema.NullOr(CallView).annotate({
    description: "Executor's own record of the call that started the trace.",
  }),
  spans: Schema.Array(SpanView),
  logs: Schema.Array(LogView),
  focused: Schema.Boolean.annotate({
    description: "true when only the named span and what it called are shown.",
  }),
  folded: Schema.Number.annotate({
    description:
      "How many engine spans are folded into the spans shown (0 with full=true). Nothing is removed: full=true shows every span.",
  }),
});

export const QueryAnswer = Schema.Struct({
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Unknown)),
  truncated: Schema.Boolean.annotate({
    description: "A limit (500 rows, 256 KB) stopped the read. Narrow the query or add LIMIT.",
  }),
  rowsRead: Schema.Number,
});

export const RunControlAnswer = Schema.Struct({
  run: Schema.String.annotate({
    description:
      "The run that now stands for the request: for a scheduled job run now, the new slot.",
  }),
  status: RunStatus,
  note: Schema.String,
});

const Since = Schema.optional(
  Schema.String.annotate({
    description:
      'Only what happened since: an ISO time, or an age such as "30m", "24h" or "7d". Default: no limit.',
  }),
);
const Limit = Schema.optional(
  Schema.NumberFromString.annotate({ description: "At most this many (1 to 100, default 100)." }),
);
const Before = Schema.optional(
  Schema.String.annotate({
    description: "For the next page: the `next` value the previous page returned.",
  }),
);
export const SqlRequest = Schema.Struct({
  sql: Schema.String.annotate({ description: "One SQLite statement. Use ? for parameters." }),
  params: Schema.optional(
    Schema.Array(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  ),
});

const Next = Schema.NullOr(Schema.String).annotate({
  description: "Pass as `before` for the next page; null on the last page.",
});
export const RecordsHealthView = Schema.Struct({
  databaseFull: Schema.NullOr(
    Schema.Struct({ bytes: Schema.Number, limit: Schema.Number, at: Time }),
  ).annotate({
    description:
      "The app's database reached this host's limit and Executor stopped the app before its storage filled, or null. While set the app does not run: delete data it no longer needs (through a new version that cleans up) or ask the host's operator to raise the limit.",
  }),
  unknownMigrations: Schema.NullOr(
    Schema.Struct({ migrations: Schema.Array(Schema.String), message: Schema.String, at: Time }),
  ).annotate({
    description:
      "Migrations the app's database has run that the active version's source lacks, or null: a deploy stopped after its migrations ran and before it was made active. The active version keeps running over the newer schema. A deploy whose source has these migrations clears it.",
  }),
  startFailure: Schema.NullOr(
    Schema.Struct({
      reason: Schema.Literals(["missing-setting", "invalid-setting", "start-failed"]),
      message: Schema.String,
      settings: Schema.Array(Schema.String),
      at: Time,
    }),
  ).annotate({
    description:
      "Why the app's code could not start on its last attempt, or null. While set nothing runs: missing-setting and invalid-setting name the settings to fix; start-failed carries the app's own error.",
  }),
  parkedRuns: Schema.Number.annotate({
    description:
      "Stored runs for a workflow or job this version no longer registers. They wait, untouched, for a version that registers it again; they are listed with status parked.",
  }),
  failedRecordWrites: Schema.Number.annotate({
    description:
      "Records Executor could not store for this app (the calls themselves were not affected). Above zero, what is listed is incomplete.",
  }),
  lastRecordWriteError: Schema.NullOr(Schema.String),
  lastRecordWriteErrorAt: Schema.NullOr(Time),
  usage: Schema.Struct({
    day: Schema.String,
    measured: Schema.Boolean,
    cpuMs: Schema.NullOr(Schema.Number),
    wallMs: Schema.NullOr(Schema.Number),
    calls: Schema.Number,
    note: Schema.NullOr(Schema.String),
  }).annotate({
    description:
      "Today's (UTC) CPU and wall time of everything this app's code ran: calls, wakes, scheduled jobs and workflow steps, as the platform reported them. calls counts those reports. A figure only: nothing is limited or refused by it. Null with a note where this host does not measure.",
  }),
  trimmed: Schema.Struct({
    bytes: Schema.Number,
    capBytes: Schema.Number,
    calls: Schema.Number,
    traces: Schema.Number,
    runs: Schema.Number,
    lastAt: Schema.NullOr(Time),
    oldestCall: Schema.NullOr(Time),
    oldestTrace: Schema.NullOr(Time),
    oldestRun: Schema.NullOr(Time),
    nothingLeftToTrim: Schema.Boolean,
  }).annotate({
    description:
      "This app's records and their size cap: how many bytes they hold now and the cap (500 MB unless the host sets another); how many calls, traces and ended runs (with their steps) the cap removed, every ordinary success before any failure and oldest first by when it ended, when it last did, and the oldest call, trace and ended run still kept. Nothing still running is removed: nothingLeftToTrim is true when the records are over the cap and everything left is still running.",
  }),
});
export const RunsPage = Schema.Struct({
  runs: Schema.Array(RunSummary),
  next: Next,
  health: RecordsHealthView,
});
export const CallsPage = Schema.Struct({
  calls: Schema.Array(CallView),
  next: Next,
  health: RecordsHealthView,
});

export const RunsQuery = Schema.Struct({
  kind: Schema.optional(Schema.Literals(["workflow", "scheduled"])),
  name: Schema.optional(
    Schema.String.annotate({ description: "A workflow's or a scheduled job's name." }),
  ),
  status: Schema.optional(RunStatus),
  since: Since,
  caller: Schema.optional(
    Schema.String.annotate({ description: "Only runs started by this user's calls." }),
  ),
  forUser: Schema.optional(
    Schema.String.annotate({ description: "Only runs the app says are for this member." }),
  ),
  limit: Limit,
  before: Before,
});

export const CallsQuery = Schema.Struct({
  since: Since,
  kind: Schema.optional(
    Schema.Literals([
      "tool",
      "mcp",
      "request",
      "wake",
      "migrate",
      "hook",
      "run-control",
      "query",
      "internal",
    ]),
  ),
  outcome: Schema.optional(
    Schema.Literals([
      "ok",
      "tool_error",
      "error",
      "crashed",
      "cut_off",
      "refused",
      "awaiting_approval",
      "approved",
      "denied",
      "undelivered",
      "unknown",
      "running",
      "failed",
    ]).annotate({
      description:
        '"failed" matches tool_error, error, crashed, cut_off, refused (Executor did not call the app, such as a wake past its limit) and undelivered (the app answered but the caller did not get it); not unknown.',
    }),
  ),
  name: Schema.optional(
    Schema.String.annotate({ description: "A tool's name or a request's path." }),
  ),
  caller: Schema.optional(Schema.String),
  approval: Schema.optional(
    Schema.String.annotate({
      description: "Only the rows of one approval request (apr_…).",
    }),
  ),
  reference: Schema.optional(
    Schema.String.annotate({
      description:
        "Only the rows of the request with this reference: the Reference an Executor answer printed. Add kind=tool for the tool call alone.",
    }),
  ),
  start: Schema.optional(
    Schema.Literals(["warm", "cold"]).annotate({
      description: "Only calls that found the app loaded (warm) or had to load it (cold).",
    }),
  ),
  limit: Limit,
  before: Before,
});

export const TraceQuery = Schema.Struct({
  span: Schema.optional(
    Schema.String.annotate({
      description:
        "Show only this span (the first that failed, if several share the name) and what it called.",
    }),
  ),
  full: Schema.optional(
    Schema.Literals(["true", "false"]).annotate({
      description:
        "true: every span, the workflow engine's own included. Default: those are folded into the step that owns them.",
    }),
  ),
});

export type RecordsPrefix = "/api" | "/api/organizations/:organization";
type TenantKey<P extends RecordsPrefix> = P extends "/api" ? never : "organization";
type TenantFields<P extends RecordsPrefix> = {
  readonly [K in TenantKey<P>]: typeof Schema.NonEmptyString;
};
/**
 * The path of an endpoint in a group generic over its prefix. HttpApiEndpoint checks a literal
 * path's params against the params schema at compile time, which it cannot do while the schema
 * depends on the unresolved prefix; the check still runs when the group is prefixed.
 */
export const prefixedPath = (path: HttpRouter.PathInput): HttpRouter.PathInput => path;
export const tenantFields = <P extends RecordsPrefix>(prefix: P): TenantFields<P> =>
  (prefix === "/api" ? {} : { organization: Schema.NonEmptyString }) as TenantFields<P>;

export const appRunsGroup = <P extends RecordsPrefix>(prefix: P) => {
  const tenant = { fields: tenantFields(prefix) };
  const app = Schema.Struct({ ...tenant.fields, app: AppId });
  const run = Schema.Struct({ ...tenant.fields, app: AppId, run: Schema.String });
  const job = Schema.Struct({ ...tenant.fields, app: AppId, job: Schema.String });
  return HttpApiGroup.make("appRuns")
    .add(
      HttpApiEndpoint.get("list", prefixedPath("/apps/:app/runs"), {
        params: app,
        query: RunsQuery,
        success: RunsPage,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        'List an app\'s workflow runs and scheduled runs, most recently changed first. Each says where it is (running, sleeping until a time, retrying, failed with its error and step, completed) and on which version. Use status "failed" or "retrying" to find what went wrong; then appRuns.get for its steps.',
      ),
      HttpApiEndpoint.get("get", prefixedPath("/apps/:app/runs/:run"), {
        params: run,
        success: RunDetail,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        "Read one run and every step it took: for each step, how many times it really ran, how many times its stored result was replayed, how it ended and with what error, and on which version. Steps of a run started over are listed again under a new generation. `actions` says whether it can be cancelled or run again now.",
      ),
      HttpApiEndpoint.post("cancel", prefixedPath("/apps/:app/runs/:run/cancel"), {
        params: run,
        success: RunControlAnswer,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        "Cancel a run. A workflow is interrupted where it is: what it already did stays done, and its compensations run. A scheduled slot that keeps retrying is forgotten, so the job's later slots run again. Needs permission to manage the app.",
      ),
      HttpApiEndpoint.post("rerun", prefixedPath("/apps/:app/runs/:run/rerun"), {
        params: run,
        success: RunControlAnswer,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        "Run again from the start, on the app's current version. A workflow run is forgotten by the engine and started over with the payload it was first started with: every step runs again, including those that had succeeded, so steps must be safe to repeat. A scheduled run makes its job run once now; the schedule is unchanged. Use it after deploying a fix. Returns at once; follow the run with appRuns.get. Needs permission to manage the app.",
      ),
      HttpApiEndpoint.post("runJob", prefixedPath("/apps/:app/jobs/:job/run"), {
        params: job,
        success: RunControlAnswer,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        "Run one of the app's scheduled jobs once now, by its name, whether or not it has run before. Its schedule is unchanged, and a job set never to overlap waits for a run in progress to end. Returns the new run's id at once; follow it with appRuns.get. Needs permission to manage the app.",
      ),
    )
    .prefix(prefix);
};

export const appRecordsGroup = <P extends RecordsPrefix>(prefix: P) => {
  const tenant = { fields: tenantFields(prefix) };
  const app = Schema.Struct({ ...tenant.fields, app: AppId });
  const trace = Schema.Struct({ ...tenant.fields, app: AppId, trace: Schema.String });
  return HttpApiGroup.make("appRecords")
    .add(
      HttpApiEndpoint.get("calls", prefixedPath("/apps/:app/records/calls"), {
        params: app,
        query: CallsQuery,
        success: CallsPage,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        "List the calls Executor made into an app, newest first: tool calls, requests to its routes and pages, wakes for scheduled and background work. Executor records each call itself, so a call is listed even when the app crashed or was stopped mid-call. Each has who called, how long it took, how it ended, and its trace for appRecords.trace.",
      ),
      HttpApiEndpoint.get("trace", prefixedPath("/apps/:app/records/traces/:trace"), {
        params: trace,
        query: TraceQuery,
        success: TraceDetail,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        "Read one trace: the spans the app's code ran (its tools, workflow steps, outbound HTTP requests with their URL and status, SQL) and its log lines, in time order, with Executor's record of the call that started it. Use `span` to see one step and what it called, such as the request a failing step made.",
      ),
      HttpApiEndpoint.post("query", prefixedPath("/apps/:app/records/query"), {
        params: app,
        payload: SqlRequest,
        success: QueryAnswer,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        "Ask any question of an app's records with one read-only SQLite statement (at most 500 rows, 256 KB). Tables: records_invocations (id, kind, name, via, caller_user, caller_org, reference, trace_id, version, started_at ms, duration_ms, outcome (running, ok, tool_error, error, crashed, cut_off, refused, awaiting_approval, approved, denied, undelivered, unknown), status_code, error_tag, error_message, bytes_out, approval, start warm|cold, start_ms for a cold start); records_traces (trace_id, part, invocation, version, root, started_at, duration_ms, status, span_count, log_count, spans JSON array of {traceId, spanId, parentSpanId, name, kind, startTime ns, endTime ns, status, attributes}, logs JSON array of {time, level, message[], annotations, traceId, spanId}); records_runs (run, kind, name, execution_id, slot, status, payload JSON, caller_user, for_user, started_at, updated_at, ended_at, wake_at, executions, generation, version_started, version_last, error JSON, trace_id); records_steps (run, generation, step, attempt, started_at, status, replayed 0/1, duration_ms, error JSON, version, trace_id). Use json_extract and json_each for JSON. Times are epoch milliseconds. For usage: count calls by name, caller or day. Needs permission to manage the app.",
      ),
      HttpApiEndpoint.post("database", prefixedPath("/apps/:app/database/query"), {
        params: app,
        payload: SqlRequest,
        success: QueryAnswer,
        error: recordsErrors,
      }).annotate(
        OpenApi.Description,
        "Read the app's own SQLite database with one statement (at most 500 rows, 256 KB). It runs inside a transaction that is always rolled back, so nothing is ever changed; a statement that writes is refused. Start with SELECT name, sql FROM sqlite_schema to see the tables. Wakes the app. Needs permission to manage the app.",
      ),
    )
    .prefix(prefix);
};

export const HostedRecordsApi = HttpApi.make("hosted-records")
  .add(appRunsGroup("/api/organizations/:organization"))
  .add(appRecordsGroup("/api/organizations/:organization"))
  .middleware(RequestRejection);

export const LocalRecordsApi = HttpApi.make("local-records")
  .add(appRunsGroup("/api"))
  .add(appRecordsGroup("/api"))
  .middleware(RequestRejection);
