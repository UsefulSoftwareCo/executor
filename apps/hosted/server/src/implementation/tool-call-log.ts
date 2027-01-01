import type {
  AppId,
  ApprovalRequestId,
  OwnerId,
  ToolCallResult,
  ToolKind,
  ToolName,
  ToolPending,
  ToolResumeResult,
} from "@executor-js/sdk/core";
import {
  awaitKind,
  foundKind,
  loggedToolCall as sharedLoggedToolCall,
  loggedToolResume as sharedLoggedToolResume,
  pruneToolCalls,
  toolCallAccountIds,
  toolCallNameLength as nameLength,
  ToolCallId,
  type ToolCallCaller,
  type ToolCallEnding,
  type ToolCallLogStore,
  type ToolCallRow,
  type ToolKindLookup,
} from "@executor-js/sdk/tool-call-log";
import { repeatEvery } from "@executor-js/sdk/scheduling";
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  type Duration,
  Effect,
  ErrorReporter,
  Fiber,
  Metric,
  Option,
  Schema,
} from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { CurrentUserId } from "../contracts/auth.ts";
import { HostedBackground } from "../contracts/executor.ts";
import { GroupDatabase } from "../contracts/groups.ts";
import { CurrentOrganization, type OrganizationId } from "../contracts/organization.ts";

export { recordCallDetails, toolCallRetentionDays } from "@executor-js/sdk/tool-call-log";
export type { LoggedCall } from "@executor-js/sdk/tool-call-log";
import { toolCallRetentionDays } from "@executor-js/sdk/tool-call-log";

const awaitedWriteTimeout = "500 millis";
const backgroundWriteTimeout = "20 seconds";
const longestKindWaitMillis = 2_000;
const maxPrunedRows = 100_000;

export class ToolCallLogTimedOut extends Schema.TaggedError<ToolCallLogTimedOut>()(
  "ToolCallLogTimedOut",
  {},
) {}

class ToolCallLogPartialWrite extends Data.TaggedError("ToolCallLogPartialWrite")<{
  readonly written: ReadonlySet<ToolCallId>;
  readonly dropped: number;
}> {}

export type ToolCallLogLoss = "timeout" | "outage" | "failure" | "interrupted";
type LogOperation = "write" | "read";

const failedStatements = Metric.counter("executor.tool_call_log.failures", {
  incremental: true,
  description: "Tool call log statements that failed, timed out or were interrupted.",
});
const droppedRows = Metric.counter("executor.tool_call_log.dropped_rows", {
  incremental: true,
  description: "Tool call log rows that were never written.",
});

const lossOf = (cause: Cause.Cause<unknown>): ToolCallLogLoss => {
  const error = Cause.findErrorOption(cause);
  if (Option.isNone(error)) return Cause.hasInterrupts(cause) ? "interrupted" : "failure";
  if (Schema.is(ToolCallLogTimedOut)(error.value)) return "timeout";
  return SqlError.isSqlError(error.value) && error.value.isRetryable ? "outage" : "failure";
};

export const reportToolCallLogLoss = (
  what: LogOperation,
  loss: ToolCallLogLoss,
  rows: number,
  cause?: Cause.Cause<unknown>,
) =>
  Effect.gen(function* () {
    yield* Metric.update(
      Metric.withAttributes(failedStatements, { operation: what, reason: loss }),
      1,
    );
    if (what === "write" && rows > 0)
      yield* Metric.update(Metric.withAttributes(droppedRows, { reason: loss }), rows);
    if (loss === "failure" && cause !== undefined) yield* ErrorReporter.report(cause);
    const ended =
      loss === "timeout" ? "timed out" : loss === "interrupted" ? "was interrupted" : "failed";
    const message =
      what === "write"
        ? `Tool call log rows were dropped: the write ${ended}`
        : `The tool call log read ${ended}`;
    yield* (cause === undefined ? Effect.logError(message) : Effect.logError(message, cause)).pipe(
      Effect.annotateLogs({
        "executor.tool_call_log.operation": what,
        "executor.tool_call_log.reason": loss,
        "executor.tool_call_log.rows": rows,
      }),
    );
  });

const reportedToolCallLogWith =
  <A>(
    timeout: Duration.Input,
    what: LogOperation,
    rows: number,
    recover: (error: unknown) => { readonly rows: number; readonly value: A } | undefined,
  ) =>
  <E, R>(statement: Effect.Effect<A, E, R>) =>
    statement.pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.fail(new ToolCallLogTimedOut()),
      }),
      Effect.withSpan(`product.tool_call_log.${what}`, {
        attributes: { "executor.tool_call_log.rows": rows },
      }),
      Effect.catchCause((cause) => {
        if (Cause.hasInterrupts(cause) && Option.isNone(Cause.findErrorOption(cause)))
          return Effect.interrupt;
        const error = Cause.findErrorOption(cause);
        const partial = Option.isSome(error) ? recover(error.value) : undefined;
        return reportToolCallLogLoss(what, lossOf(cause), partial?.rows ?? rows, cause).pipe(
          Effect.as(partial?.value),
        );
      }),
    );

export const reportedToolCallLog =
  (timeout: Duration.Input, what: LogOperation = "write", rows = 1) =>
  <A, E, R>(statement: Effect.Effect<A, E, R>) =>
    reportedToolCallLogWith<A>(timeout, what, rows, () => undefined)(statement);
const InBackground = Context.Reference<boolean>("hosted/ToolCallLogInBackground", {
  defaultValue: () => false,
});
const detached = <R>(write: Effect.Effect<void, never, R>) =>
  Effect.gen(function* () {
    const work = write.pipe(Effect.provideContext(yield* Effect.context<R>()));
    const background = yield* HostedBackground;
    if (
      background === undefined ||
      !(yield* background(work.pipe(Effect.provideService(InBackground, true))))
    )
      yield* work;
  });

const awaited =
  <A>(
    what: LogOperation = "write",
    recover: (error: unknown) => { readonly rows: number; readonly value: A } | undefined = () =>
      undefined,
  ) =>
  <E, R>(statement: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const background = yield* HostedBackground;
      const result = yield* Deferred.make<A | undefined>();
      const work = statement.pipe(
        reportedToolCallLogWith(backgroundWriteTimeout, what, what === "read" ? 0 : 1, recover),
        Effect.flatMap((value) => Deferred.succeed(result, value)),
        Effect.asVoid,
        Effect.provideContext(yield* Effect.context<R>()),
      );
      if (background === undefined || !(yield* background(work)))
        return yield* statement.pipe(
          reportedToolCallLogWith(awaitedWriteTimeout, what, what === "read" ? 0 : 1, recover),
        );
      return yield* Deferred.await(result).pipe(
        Effect.timeoutOrElse({
          duration: awaitedWriteTimeout,
          orElse: () =>
            Effect.logWarning(`The tool call log ${what} outlasted its caller's wait`).pipe(
              Effect.as(undefined),
            ),
        }),
      );
    });

const logDatabase = Effect.flatten(GroupDatabase);
const timestamp = (millis: number) => new Date(millis).toISOString();

export interface QueuedToolCall {
  readonly row: ToolCallRow;
  readonly organization: OrganizationId;
  readonly owner: OwnerId;
  readonly user: string | undefined;
  readonly lookup?: { readonly kind: ToolKindLookup; readonly until: number } | undefined;
  readonly stored: Deferred.Deferred<ToolCallId | undefined>;
}

export interface ToolCallLogBatch {
  readonly queued: Array<QueuedToolCall>;
  draining: boolean;
}

export const CurrentToolCallLogBatch = Context.Reference<ToolCallLogBatch | undefined>(
  "hosted/ToolCallLogBatch",
  { defaultValue: () => undefined },
);

export const makeToolCallLogBatch = (): ToolCallLogBatch => ({ queued: [], draining: false });

export const toolCallLogInsertRows = 200;

export const drainToolCallLog = <R>(
  batch: ToolCallLogBatch,
  write: (
    calls: ReadonlyArray<QueuedToolCall>,
  ) => Effect.Effect<ReadonlySet<ToolCallId> | undefined, never, R>,
) => {
  let writing: ReadonlyArray<QueuedToolCall> = [];
  const next = Effect.sync(() => {
    writing = batch.queued.splice(0, toolCallLogInsertRows);
    if (writing.length === 0) batch.draining = false;
    return writing;
  });
  const settle = (
    calls: ReadonlyArray<QueuedToolCall>,
    written: ReadonlySet<ToolCallId> | undefined,
  ) =>
    Effect.forEach(
      calls,
      (call) =>
        Deferred.succeed(call.stored, written?.has(call.row.id) === true ? call.row.id : undefined),
      { discard: true },
    );
  return Effect.gen(function* () {
    while ((yield* next).length > 0) {
      const calls = writing;
      yield* settle(calls, yield* write(calls));
      writing = [];
    }
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.gen(function* () {
        const lost = [...writing, ...batch.queued.splice(0)];
        writing = [];
        batch.draining = false;
        for (const { lookup } of lost) lookup?.kind.interruptUnsafe();
        yield* settle(lost, undefined);
        if (lost.length > 0) yield* reportToolCallLogLoss("write", "interrupted", lost.length);
      }),
    ),
  );
};

export const queueToolCall = <R, R2>(
  batch: ToolCallLogBatch,
  call: QueuedToolCall,
  start: (drain: Effect.Effect<void>) => Effect.Effect<void, never, R2>,
  write: (
    calls: ReadonlyArray<QueuedToolCall>,
  ) => Effect.Effect<ReadonlySet<ToolCallId> | undefined, never, R>,
) =>
  Effect.gen(function* () {
    batch.queued.push(call);
    if (batch.draining) return;
    batch.draining = true;
    const context = yield* Effect.context<R>();
    yield* start(drainToolCallLog(batch, write).pipe(Effect.provideContext(context)));
  });

const insertedIds = Schema.Array(Schema.Struct({ id: ToolCallId }));

const hasLoneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const loneSurrogates = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const validPgText = (value: string | null | undefined) =>
  value === null || value === undefined || (!value.includes("\0") && !hasLoneSurrogate.test(value));
const sanitizePgText = (value: string) =>
  value.replaceAll("\0", "").replace(loneSurrogates, "\uFFFD");
const truncateCodePoints = (value: string, max: number) => Array.from(value).slice(0, max).join("");
const safeToolName = (row: ToolCallRow) =>
  row.ending.errorType === "ToolNotFound"
    ? null
    : truncateCodePoints(sanitizePgText(row.tool), nameLength);
const validPgInt = (value: number | undefined) =>
  value === undefined || (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647);

const encodeCall = (call: QueuedToolCall) => {
  const { row, organization, owner, user } = call;
  const accounts = toolCallAccountIds(row.details.accounts);
  const identifiers = [
    row.id,
    organization,
    owner,
    user,
    row.caller.source,
    row.caller.sourceId,
    row.caller.session,
    row.caller.execution,
    row.app,
    row.details.version,
    row.details.kind,
    row.ending.status,
    row.ending.errorType,
    row.approval?.id,
    row.traceId,
    ...accounts,
  ];
  if (
    !identifiers.every(validPgText) ||
    !Number.isFinite(row.startedAt) ||
    (row.approval !== undefined && !Number.isFinite(row.approval.expiresAt)) ||
    !Number.isFinite(row.durationMs) ||
    !validPgInt(row.ending.statusCode)
  )
    return undefined;
  return {
    id: row.id,
    organization_id: organization,
    owner,
    user_id: user ?? null,
    source: row.caller.source,
    source_id: row.caller.sourceId ?? null,
    grant_id: row.caller.source === "agent" ? (row.caller.sourceId ?? null) : null,
    session_id: row.caller.session ?? null,
    run_id: row.caller.execution ?? null,
    app_id: row.app,
    version_id: row.details.version ?? null,
    tool: safeToolName(row),
    kind: row.details.kind ?? null,
    status: row.ending.status,
    error_type: row.ending.errorType ?? null,
    status_code: row.ending.statusCode ?? null,
    approval_id: row.approval?.id ?? null,
    approval_expires_at: row.approval === undefined ? null : timestamp(row.approval.expiresAt),
    started_at: timestamp(row.startedAt),
    duration_ms: Math.min(2147483647, Math.max(0, Math.trunc(row.durationMs))),
    trace_id: row.traceId ?? null,
    accounts,
  };
};

const insertCalls = (calls: ReadonlyArray<QueuedToolCall>) =>
  Effect.gen(function* () {
    const valid: Array<QueuedToolCall> = [];
    const encoded: Array<NonNullable<ReturnType<typeof encodeCall>>> = [];
    for (const call of calls) {
      const record = encodeCall(call);
      if (record !== undefined) {
        valid.push(call);
        encoded.push(record);
      }
    }
    const rejected = calls.length - valid.length;
    if (encoded.length === 0) {
      if (rejected > 0)
        return yield* new ToolCallLogPartialWrite({ written: new Set(), dropped: rejected });
      return new Set<ToolCallId>();
    }
    const sql = yield* logDatabase;
    const input = JSON.stringify(encoded);
    const rows = yield* sql`with input as (
        select * from jsonb_to_recordset(${input}::jsonb) as r(id text, organization_id text,
          owner text, user_id text, source text, source_id text, grant_id text, session_id text,
          run_id text, app_id text, version_id text, tool text, kind text, status text,
          error_type text, status_code integer, approval_id text, approval_expires_at timestamptz,
          started_at timestamptz, duration_ms integer, trace_id text, accounts jsonb)
      ), inserted as (
        insert into hosted_tool_calls (id, organization_id, user_id, user_name, source, source_id,
          source_name, connection_id, connection_name, session_id, run_id, app_id, app_name,
          version_id, tool, kind, status, error_type, status_code, approval_id,
          approval_expires_at, started_at, duration_ms, trace_id)
        select r.id, r.organization_id, r.user_id,
          (select left(u.name, ${nameLength}) from "user" u where u.id = r.user_id),
          r.source, r.source_id,
          case r.source
            when 'agent' then (select left(c.name, ${nameLength}) from "mcpGrant" g
              join "oauthClient" c on c."clientId" = g."clientId" where g.id = r.grant_id)
            when 'api-key' then (select left(k.name, ${nameLength}) from apikey k
              where k.id = r.source_id)
          end,
          (select g.connection from "mcpGrant" g where g.id = r.grant_id),
          (select left(mc.name, ${nameLength}) from "mcpGrant" g
            join "mcpConnection" mc on mc.id = g.connection
            where g.id = r.grant_id),
          r.session_id, r.run_id, app.id, left(app.name, ${nameLength}), r.version_id, r.tool,
          r.kind, r.status, r.error_type, r.status_code, r.approval_id, r.approval_expires_at,
          r.started_at, r.duration_ms, r.trace_id
        from input r
        join executor_apps app on app.id = r.app_id and app.owner = r.owner
        returning id, organization_id
      ), accounts as (
        insert into hosted_tool_call_accounts (call_id, account_id, account_name, shared, owner_id)
        select inserted.id, a.id, left(a.label, ${nameLength}), false, h.personal_user_id
        from inserted
        join input r on r.id = inserted.id
        join executor_accounts a on a.id in (select jsonb_array_elements_text(r.accounts))
        join hosted_account_access h on h.account_id = a.id
          and h.organization_id = inserted.organization_id
      )
      select id from inserted`;
    const written = new Set(
      (yield* Schema.decodeUnknownEffect(insertedIds)(rows)).map((row) => row.id),
    );
    const missing = valid.filter(
      (call) => !written.has(call.row.id) && call.row.ending.errorType !== "AppNotFound",
    ).length;
    const dropped = rejected + missing;
    if (dropped > 0) return yield* new ToolCallLogPartialWrite({ written, dropped });
    return written;
  });

const recoverPartialWrite = (error: unknown) =>
  error instanceof ToolCallLogPartialWrite
    ? { rows: error.dropped, value: error.written }
    : undefined;

const withFoundKind = (call: QueuedToolCall, lookup: ToolKindLookup): QueuedToolCall => {
  const kind = foundKind(lookup);
  return kind === undefined
    ? call
    : { ...call, row: { ...call.row, details: { ...call.row.details, kind } } };
};

const recordKindLater = (id: ToolCallId, lookup: ToolKindLookup) =>
  Effect.gen(function* () {
    const background = yield* HostedBackground;
    const work = Effect.gen(function* () {
      const kind = yield* awaitKind(lookup);
      if (kind === undefined) return;
      const sql = yield* logDatabase;
      yield* sql`update hosted_tool_calls set kind = ${kind} where id = ${id} and kind is null`;
    }).pipe(
      reportedToolCallLog(backgroundWriteTimeout, "write", 0),
      Effect.asVoid,
      Effect.provideContext(yield* Effect.context<GroupDatabase>()),
    );
    if (background === undefined || !(yield* background(work))) lookup.interruptUnsafe();
  });

const writeCalls = (calls: ReadonlyArray<QueuedToolCall>) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const waits = yield* InBackground;
    const named = yield* Effect.forEach(
      calls,
      (call) =>
        Effect.gen(function* () {
          if (call.lookup === undefined) return call;
          const { kind, until } = call.lookup;
          if (waits && until > now)
            yield* Fiber.await(kind).pipe(Effect.timeoutOption(until - now));
          return withFoundKind(call, kind);
        }),
      { concurrency: "unbounded" },
    );
    const written = yield* insertCalls(named).pipe(
      reportedToolCallLogWith(backgroundWriteTimeout, "write", calls.length, recoverPartialWrite),
    );
    for (const { row, lookup } of named)
      if (lookup !== undefined && row.details.kind === undefined)
        yield* written?.has(row.id) === true
          ? recordKindLater(row.id, lookup.kind)
          : Effect.sync(() => lookup.kind.interruptUnsafe());
    return written;
  });

export const dashboardRunReference = (requestId: ApprovalRequestId) =>
  Effect.gen(function* () {
    const organization = yield* CurrentOrganization;
    const user = (yield* CurrentUserId) ?? null;
    const sql = yield* logDatabase;
    const rows = yield* sql`select id from hosted_tool_calls
      where organization_id = ${organization.organization} and approval_id = ${requestId}
        and source = 'dashboard' and user_id = ${user}::text and status <> 'succeeded'`;
    return Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Struct({ id: ToolCallId }))(rows[0]),
    )?.id;
  }).pipe(awaited("read"));

const updateResumed = (requestId: ApprovalRequestId, ending: ToolCallEnding, startedAt: number) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const organization = yield* CurrentOrganization;
    const sql = yield* logDatabase;
    const user = yield* CurrentUserId;
    const answered = ending.status !== "expired" && ending.approval === undefined;
    const ran = ending.status === "succeeded" || ending.status === "failed";
    const rows = yield* sql`update hosted_tool_calls set
        approval_id = ${ending.approval?.id ?? requestId},
        approval_expires_at = coalesce(${ending.approval === undefined ? null : timestamp(ending.approval.expiresAt)}::timestamptz, approval_expires_at),
        status = ${ending.status}, error_type = ${ending.errorType ?? null}::text,
        status_code = ${ending.statusCode ?? null}::integer,
        decided_by = ${answered ? (user ?? null) : null}::text,
        decided_by_name = (select left(u.name, ${nameLength}) from "user" u
          where u.id = ${answered ? (user ?? null) : null}::text),
        decided_at = ${answered ? timestamp(startedAt) : null}::timestamptz,
        duration_ms = coalesce(duration_ms, 0) + ${ran ? Math.max(0, now - startedAt) : 0}::integer
      where organization_id = ${organization.organization} and approval_id = ${requestId}
        and (status = 'awaiting-approval'
          or (status = 'expired' and ${ending.status}::text <> 'expired'))
      returning id`;
    return Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Struct({ id: ToolCallId }))(rows[0]),
    )?.id;
  });

const insertRow = (row: ToolCallRow, wait: boolean, lookup: ToolKindLookup | undefined) =>
  Effect.gen(function* () {
    const organization = yield* CurrentOrganization;
    const call: QueuedToolCall = {
      row,
      organization: organization.organization,
      owner: organization.owner,
      user: yield* CurrentUserId,
      lookup:
        lookup === undefined
          ? undefined
          : { kind: lookup, until: (yield* Clock.currentTimeMillis) + longestKindWaitMillis },
      stored: yield* Deferred.make<ToolCallId | undefined>(),
    };
    if (wait) {
      const written = yield* insertCalls([call]).pipe(awaited("write", recoverPartialWrite));
      const stored = written?.has(row.id) === true ? row.id : undefined;
      if (lookup !== undefined)
        yield* stored === undefined
          ? Effect.sync(() => lookup.interruptUnsafe())
          : recordKindLater(stored, lookup);
      return stored;
    }
    const batch = (yield* CurrentToolCallLogBatch) ?? makeToolCallLogBatch();
    yield* queueToolCall(batch, call, detached, writeCalls);
    return undefined;
  });
const resumeRow = (
  requestId: ApprovalRequestId,
  ending: ToolCallEnding,
  startedAt: number,
  wait: boolean,
) =>
  Effect.gen(function* () {
    const update = updateResumed(requestId, ending, startedAt);
    if (!wait) {
      yield* detached(
        update.pipe(
          Effect.retry({ times: 1 }),
          reportedToolCallLog(backgroundWriteTimeout),
          Effect.asVoid,
        ),
      );
      return undefined;
    }
    const reference = yield* update.pipe(awaited());
    if (reference === undefined)
      yield* detached(update.pipe(reportedToolCallLog(backgroundWriteTimeout), Effect.asVoid));
    return reference;
  });
const hostedStore: ToolCallLogStore<
  Effect.Services<ReturnType<typeof insertRow>> | Effect.Services<ReturnType<typeof resumeRow>>
> = { insert: insertRow, resume: resumeRow };

export const loggedToolCall = <E, R>(
  caller: ToolCallCaller | undefined,
  call: { readonly app: AppId; readonly tool: ToolName; readonly kind?: ToolKind | undefined },
  approvals: boolean,
  work: Effect.Effect<ToolCallResult, E, R>,
) => sharedLoggedToolCall(hostedStore, caller, call, approvals, work);

export const loggedToolResume = <A extends ToolResumeResult | typeof ToolPending.Type, E, R>(
  requestId: ApprovalRequestId,
  work: Effect.Effect<A, E, R>,
) => sharedLoggedToolResume(hostedStore, requestId, work);

export const pruneToolCallLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update hosted_tool_calls set status = 'expired', decided_at = approval_expires_at
    where status = 'awaiting-approval' and approval_expires_at <= now()`;
  yield* pruneToolCalls(sql, {
    table: "hosted_tool_calls",
    cutoff: sql`now() - make_interval(days => ${toolCallRetentionDays})`,
    maxRows: maxPrunedRows,
  });
}).pipe(Effect.withSpan("product.tool_call_log.prune"));

// external: PGlite has no autovacuum. Without planner statistics Postgres expects a few dozen calls
// in an organization, and reads the whole log to find one page. The conditions are the ones
// autovacuum uses, and the size on disk, because PGlite forgets the count of changes on a restart.
// A vacuum counts the rows too (reltuples), so only pg_statistic tells whether there are any yet.
export const refreshToolCallStatistics = (
  table: "hosted_tool_calls" | "hosted_tool_call_accounts",
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const outdated = yield* sql`select 1 from pg_class c
      left join pg_stat_user_tables s on s.relid = c.oid
      where c.oid = to_regclass(${table}) and pg_relation_size(c.oid) > 0
        and (not exists (select 1 from pg_statistic where starelid = c.oid)
          or s.n_mod_since_analyze > 50 + 0.1 * c.reltuples
          or pg_relation_size(c.oid) > 1.2 * c.relpages * current_setting('block_size')::int)`;
    if (outdated.length > 0) yield* sql`analyze ${sql(table)}`;
  }).pipe(Effect.withSpan("product.tool_call_log.statistics"));

export const keepToolCallLog = Effect.all(
  [
    refreshToolCallStatistics("hosted_tool_calls").pipe(
      repeatEvery("5 minutes", "Tool call statistics refresh failed", { logCause: true }),
    ),
    refreshToolCallStatistics("hosted_tool_call_accounts").pipe(
      repeatEvery("5 minutes", "Tool call statistics refresh failed", { logCause: true }),
    ),
    pruneToolCallLog.pipe(
      repeatEvery("5 minutes", "Tool call log pruning failed", { logCause: true }),
    ),
  ],
  { concurrency: "unbounded", discard: true },
);
