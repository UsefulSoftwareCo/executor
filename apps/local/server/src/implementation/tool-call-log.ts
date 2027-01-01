import {
  type App,
  AppId,
  type ApprovalRequestId,
  type Executor,
  RequestInvalid,
  StorageError,
  type ToolCallResult,
  type ToolKind,
  type ToolName,
  type ToolPending,
  type ToolResumeResult,
  Cursor,
} from "@executor-js/sdk/core";
import {
  awaitKind,
  loggedToolCall,
  loggedToolResume,
  recordedToolName,
  toolCallAccountIds,
  toolCallCountLimit,
  toolCallFilterChoices,
  ToolCallId,
  toolCallNameLength as nameLength,
  toolCallPage,
  pruneToolCalls,
  toolCallRetentionDays,
  ToolCallSource,
  ToolCallStatus,
  type ToolCall,
  type ToolCallCaller,
  type ToolCallEnding,
  type ToolCallFilters,
  type ToolCallLogStore,
  type ToolCallPage,
  type ToolCallQuery,
  type ToolCallRange,
  type ToolCallRow,
  type ToolKindLookup,
} from "@executor-js/sdk/tool-call-log";
import { Cause, Clock, Effect, Option, Schema, type Scope } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient, type Statement } from "effect/sql";
import { DashboardApi } from "../contracts/dashboard.ts";
import type { LocalMcpOAuth } from "./mcp-oauth.ts";

const dayMillis = 24 * 60 * 60_000;
const rangeMillis: Record<ToolCallRange, number> = {
  "24h": dayMillis,
  "7d": 7 * dayMillis,
  "30d": 30 * dayMillis,
};
const retentionMillis = toolCallRetentionDays * dayMillis;
const timestamp = (millis: number) => new Date(millis).toISOString();

export const migrateToolCallLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table local_tool_calls (
    id text primary key,
    source text not null check (source in ('agent', 'api-key', 'dashboard', 'schedule', 'webhook', 'workflow')),
    source_id text,
    source_name text,
    connection_id text,
    connection_name text,
    run_id text,
    app_id text not null,
    app_name text not null,
    version_id text,
    tool text,
    kind text check (kind in ('query', 'mutation')),
    status text not null check (status in ('awaiting-approval', 'succeeded', 'failed', 'denied', 'expired')),
    error_type text,
    status_code integer,
    approval_id text,
    approval_expires_at timestamptz,
    decided_at timestamptz,
    started_at timestamptz not null,
    duration_ms integer,
    trace_id text,
    check ((approval_id is null) = (approval_expires_at is null))
  )`;
  yield* sql`create index local_tool_calls_started on local_tool_calls (started_at desc, id desc)`;
  yield* sql`create index local_tool_calls_approval on local_tool_calls (approval_id)
    where approval_id is not null`;
  yield* sql`create table local_tool_call_accounts (
    call_id text not null references local_tool_calls(id) on delete cascade,
    account_id text not null,
    account_name text not null,
    primary key (call_id, account_id)
  )`;
});

export interface LoggedAgent {
  readonly name: string | null;
  readonly connection: { readonly id: string; readonly name: string } | undefined;
}
export type AgentLookup = (grant: string) => Effect.Effect<LoggedAgent | undefined>;

const reportFailure = (what: string) =>
  Effect.catchCause((cause: Cause.Cause<unknown>) =>
    (Cause.hasInterrupts(cause)
      ? Effect.void
      : Effect.logWarning(`The tool call log ${what} failed`, cause)
    ).pipe(Effect.as(undefined)),
  );

const insertCall = (sql: SqlClient.SqlClient, agents: AgentLookup, row: ToolCallRow) =>
  Effect.gen(function* () {
    const agent =
      row.caller.source === "agent" && row.caller.sourceId !== undefined
        ? yield* agents(row.caller.sourceId)
        : undefined;
    const rows = yield* sql`with app as (
        select id, name from executor_apps where id = ${row.app}
      ), inserted as (
        insert into local_tool_calls (id, source, source_id, source_name, connection_id,
          connection_name, run_id, app_id, app_name, version_id, tool, kind, status, error_type,
          status_code, approval_id, approval_expires_at, started_at, duration_ms, trace_id)
        select ${row.id}, ${row.caller.source}, ${row.caller.sourceId ?? null}::text,
          ${agent?.name?.slice(0, nameLength) ?? null}::text,
          ${agent?.connection?.id ?? null}::text,
          ${agent?.connection?.name.slice(0, nameLength) ?? null}::text,
          ${row.caller.execution ?? null}::text,
          app.id, left(app.name, ${nameLength}), ${row.details.version ?? null}::text,
          ${recordedToolName(row)}::text, ${row.details.kind ?? null}::text,
          ${row.ending.status}, ${row.ending.errorType ?? null}::text,
          ${row.ending.statusCode ?? null}::integer, ${row.approval?.id ?? null}::text,
          ${row.approval === undefined ? null : timestamp(row.approval.expiresAt)}::timestamptz,
          ${timestamp(row.startedAt)}::timestamptz, ${row.durationMs}::integer,
          ${row.traceId ?? null}::text
        from app
        returning id
      ), accounts as (
        insert into local_tool_call_accounts (call_id, account_id, account_name)
        select inserted.id, a.id, left(a.label, ${nameLength})
        from inserted
        join executor_accounts a on a.id in (
          select jsonb_array_elements_text(${JSON.stringify(toolCallAccountIds(row.details.accounts))}::jsonb))
      )
      select id from inserted`;
    return rows.length > 0 ? row.id : undefined;
  }).pipe(reportFailure("write"), Effect.withSpan("product.tool_call_log.write"));

const recordKindLater = (sql: SqlClient.SqlClient, id: ToolCallId, lookup: ToolKindLookup) =>
  Effect.gen(function* () {
    const kind = yield* awaitKind(lookup);
    if (kind !== undefined)
      yield* sql`update local_tool_calls set kind = ${kind} where id = ${id} and kind is null`;
  }).pipe(reportFailure("write"));

const updateResumed = (
  sql: SqlClient.SqlClient,
  requestId: ApprovalRequestId,
  ending: ToolCallEnding,
  startedAt: number,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const answered = ending.status !== "expired" && ending.approval === undefined;
    const ran = ending.status === "succeeded" || ending.status === "failed";
    const rows = yield* sql`update local_tool_calls set
        approval_id = ${ending.approval?.id ?? requestId},
        approval_expires_at = coalesce(${ending.approval === undefined ? null : timestamp(ending.approval.expiresAt)}::timestamptz, approval_expires_at),
        status = ${ending.status}, error_type = ${ending.errorType ?? null}::text,
        status_code = ${ending.statusCode ?? null}::integer,
        decided_at = ${answered ? timestamp(startedAt) : null}::timestamptz,
        duration_ms = coalesce(duration_ms, 0) + ${ran ? Math.max(0, now - startedAt) : 0}::integer
      where approval_id = ${requestId}
        and (status = 'awaiting-approval'
          or (status = 'expired' and ${ending.status}::text <> 'expired'))
      returning id`;
    return Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Struct({ id: ToolCallId }))(rows[0]),
    )?.id;
  }).pipe(reportFailure("write"), Effect.withSpan("product.tool_call_log.write"));

export const localToolCallLog = (
  sql: SqlClient.SqlClient,
  agents: AgentLookup,
  server: Scope.Scope,
) => {
  const store: ToolCallLogStore<never> = {
    insert: (row, _wait, lookup) =>
      insertCall(sql, agents, row).pipe(
        Effect.tap((stored) => {
          if (lookup === undefined) return Effect.void;
          return stored === undefined
            ? Effect.sync(() => lookup.interruptUnsafe())
            : Effect.forkIn(recordKindLater(sql, stored, lookup), server);
        }),
      ),
    resume: (requestId, ending, startedAt) => updateResumed(sql, requestId, ending, startedAt),
  };
  return {
    call: <E, R>(
      caller: ToolCallCaller,
      call: { readonly app: AppId; readonly tool: ToolName; readonly kind?: ToolKind | undefined },
      work: Effect.Effect<ToolCallResult, E, R>,
    ) => loggedToolCall(store, caller, call, true, work),
    resume: <A extends ToolResumeResult | typeof ToolPending.Type, E, R>(
      requestId: ApprovalRequestId,
      work: Effect.Effect<A, E, R>,
    ) => loggedToolResume(store, requestId, work),
    prune: Effect.gen(function* () {
      const kept = timestamp((yield* Clock.currentTimeMillis) - retentionMillis);
      yield* pruneToolCalls(sql, { table: "local_tool_calls", cutoff: sql`${kept}::timestamptz` });
    }).pipe(Effect.withSpan("product.tool_call_log.prune")),
  };
};
export type LocalToolCallLog = ReturnType<typeof localToolCallLog>;

const storageFailure = Effect.mapError(() => new StorageError());

const CursorParts = Schema.Struct({
  startedAt: Schema.String.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u),
  ),
  id: ToolCallId,
});
const cursorOf = (startedAt: string, id: string) => Cursor.make(`${startedAt}~${id}`);
const readCursor = (cursor: Cursor) => {
  const [startedAt, id, ...rest] = cursor.split("~");
  return rest.length === 0
    ? Schema.decodeUnknownOption(CursorParts)({ startedAt, id })
    : Option.none();
};

const containing = (search: string) => `%${search.replace(/[\\%_]/gu, (char) => `\\${char}`)}%`;

const NullableString = Schema.NullOr(Schema.String);
const Millis = Schema.NullOr(Schema.Number);
const CallRow = Schema.Struct({
  id: ToolCallId,
  started_ms: Schema.Number,
  started_text: Schema.String,
  source: ToolCallSource,
  source_id: NullableString,
  source_name: NullableString,
  connection_id: NullableString,
  connection_name: NullableString,
  run_id: NullableString,
  app_id: AppId,
  app_name: Schema.String,
  version_id: NullableString,
  tool: NullableString,
  kind: Schema.NullOr(Schema.Literals(["query", "mutation"])),
  status: ToolCallStatus,
  error_type: NullableString,
  status_code: Schema.NullOr(Schema.Number),
  approval_id: NullableString,
  expires_ms: Millis,
  decided_ms: Millis,
  duration_ms: Schema.NullOr(Schema.Number),
  accounts: Schema.fromJsonString(
    Schema.Array(Schema.Struct({ id: NullableString, name: NullableString })),
  ),
});
type CallRow = typeof CallRow.Type;

const decision = (status: ToolCallStatus): "pending" | "approved" | "denied" | "expired" => {
  switch (status) {
    case "awaiting-approval":
      return "pending";
    case "denied":
      return "denied";
    case "expired":
      return "expired";
    default:
      return "approved";
  }
};

const toCall = (row: CallRow, icons: ReadonlyMap<string, string>): Omit<ToolCall, "run"> => ({
  id: row.id,
  startedAt: new Date(row.started_ms),
  member: null,
  source: {
    kind: row.source,
    id: row.source_id,
    name: row.source_name,
    icon: row.source_id === null ? null : (icons.get(row.source_id) ?? null),
  },
  connection:
    row.connection_id === null ? null : { id: row.connection_id, name: row.connection_name },
  session: null,
  app: { id: row.app_id, name: row.app_name },
  tool: row.tool,
  kind: row.kind,
  accounts: row.accounts,
  status: row.status,
  errorType: row.error_type,
  statusCode: row.status_code,
  approval:
    row.approval_id === null || row.expires_ms === null
      ? null
      : {
          decision: decision(row.status),
          expiresAt: new Date(row.expires_ms),
          decidedBy: null,
          decidedAt: row.decided_ms === null ? null : new Date(row.decided_ms),
        },
  durationMs: row.duration_ms,
  version: row.version_id,
});

const appRecords = (executor: Executor, ids: ReadonlyArray<AppId>) =>
  Effect.gen(function* () {
    const wanted = new Set(ids);
    if (wanted.size === 0) {
      const none: ReadonlyArray<App> = [];
      return none;
    }
    return (yield* executor.apps.list()).filter((app) => wanted.has(app.id));
  });

export type AgentIcons = Effect.Effect<ReadonlyMap<string, string>>;

export const localToolCallReads = (
  sql: SqlClient.SqlClient,
  executor: Executor,
  icons: AgentIcons,
) => {
  const list = (query: ToolCallQuery) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const nowText = timestamp(now);
      const limit = query.limit ?? toolCallPage.default;
      const search = query.search?.trim() ?? "";
      const reference = Schema.is(ToolCallId)(search) ? search : null;
      const cursor =
        query.cursor === undefined ? undefined : Option.getOrUndefined(readCursor(query.cursor));
      if (query.cursor !== undefined && cursor === undefined)
        return yield* new RequestInvalid({ part: "query" });
      const status = sql`(case when c.status = 'awaiting-approval'
        and c.approval_expires_at <= ${nowText}::timestamptz then 'expired' else c.status end)`;
      const since = timestamp(now - rangeMillis[query.range ?? "7d"]);
      const kept = timestamp(now - retentionMillis);
      const pattern = reference === null && search !== "" ? containing(search) : null;
      const scope: Statement.Fragment = sql`c.started_at >= ${kept}::timestamptz`;
      const storedKind: Statement.Fragment =
        query.kind === undefined
          ? sql`true`
          : query.kind === "unrecorded"
            ? sql`c.kind is null`
            : sql`c.kind = ${query.kind}`;
      const matching: Statement.Fragment =
        reference !== null
          ? sql`${scope} and c.id = ${reference}`
          : sql`${scope}
            and c.started_at >= ${since}::timestamptz
            and (${query.app ?? null}::text is null or c.app_id = ${query.app ?? null})
            and (${query.tool ?? null}::text is null or c.tool = ${query.tool ?? null})
            and ${storedKind}
            and (${query.status ?? null}::text is null or ${status} = ${query.status ?? null})
            and (${query.source ?? null}::text is null or c.source = ${query.source ?? null})
            and (${query.agent ?? null}::text is null or c.source_id = ${query.agent ?? null})
            and (${query.connection ?? null}::text is null
              or c.connection_id = ${query.connection ?? null})
            and (${query.run ?? null}::text is null or c.run_id = ${query.run ?? null})
            and (${pattern}::text is null
              or c.tool ilike ${pattern} or c.app_name ilike ${pattern}
              or c.source_name ilike ${pattern}
              or exists (select 1 from local_tool_call_accounts a
                where a.call_id = c.id and a.account_name ilike ${pattern}))`;
      const after: Statement.Fragment =
        cursor === undefined
          ? sql`true`
          : sql`(c.started_at, c.id) < (${cursor.startedAt}::timestamptz, ${cursor.id})`;
      const read = Effect.gen(function* () {
        const rows = yield* sql`select c.id,
            (extract(epoch from c.started_at) * 1000)::float8 as started_ms,
            to_char(c.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as started_text,
            c.source, c.source_id, c.source_name, c.connection_id, c.connection_name, c.run_id,
            c.app_id, c.app_name, c.version_id, c.tool, c.kind, ${status} as status,
            c.error_type, c.status_code, c.approval_id,
            (extract(epoch from c.approval_expires_at) * 1000)::float8 as expires_ms,
            (extract(epoch from coalesce(c.decided_at,
              case when ${status} = 'expired' then c.approval_expires_at end)) * 1000)::float8
              as decided_ms,
            c.duration_ms,
            coalesce((select json_agg(json_build_object('id', a.account_id, 'name', a.account_name)
                order by a.account_name)
              from local_tool_call_accounts a where a.call_id = c.id), '[]'::json)::text as accounts
          from local_tool_calls c
          where ${matching} and ${after}
          order by c.started_at desc, c.id desc
          limit ${limit + 1}`;
        const decoded = yield* Schema.decodeUnknownEffect(Schema.Array(CallRow))(rows);
        const page = decoded.slice(0, limit);
        const runIds = [
          ...new Set(page.flatMap((row) => (row.run_id === null ? [] : [row.run_id]))),
        ];
        const runs =
          runIds.length === 0
            ? []
            : yield* sql`select run_id as id, count(*)::int as calls from local_tool_calls
                where ${sql.in("run_id", runIds)} and started_at >= ${kept}::timestamptz
                group by run_id`.pipe(
                Effect.flatMap(
                  Schema.decodeUnknownEffect(
                    Schema.Array(Schema.Struct({ id: Schema.String, calls: Schema.Number })),
                  ),
                ),
              );
        const counted = yield* sql`select count(*)::int as count from (
            select 1 from local_tool_calls c where ${matching} limit ${toolCallCountLimit + 1}) t`;
        const { count } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ count: Schema.Number }),
        )(counted[0]);
        return { decoded, page, runs, count };
      }).pipe(storageFailure);
      const { decoded, page, runs, count } = yield* read;
      const last = page.at(-1);
      const agentIcons = yield* icons;
      const runCalls = new Map(runs.map((run) => [run.id, run.calls]));
      const result: ToolCallPage = {
        items: page.map((row) => ({
          ...toCall(row, agentIcons),
          run:
            row.run_id === null ? null : { id: row.run_id, calls: runCalls.get(row.run_id) ?? 1 },
        })),
        ...(decoded.length > limit && last !== undefined
          ? { next: cursorOf(last.started_text, last.id) }
          : {}),
        total: Math.min(count, toolCallCountLimit),
        totalCapped: count > toolCallCountLimit,
        apps: yield* appRecords(
          executor,
          page.map((row) => row.app_id),
        ),
      };
      return result;
    });

  const Choice = Schema.Struct({ id: Schema.String, name: NullableString });
  const filters = (range: ToolCallRange | undefined) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const since = timestamp(now - rangeMillis[range ?? "7d"]);
      const visible: Statement.Fragment = sql`c.started_at >= ${since}::timestamptz`;
      const choices = yield* Effect.gen(function* () {
        const apps = yield* sql`select c.app_id as id,
            (array_agg(c.app_name order by c.started_at desc))[1] as name
          from local_tool_calls c where ${visible}
          group by c.app_id order by max(c.started_at) desc limit ${toolCallFilterChoices}`;
        const agents = yield* sql`select c.source, c.source_id as id,
            (array_agg(c.source_name order by c.started_at desc))[1] as name
          from local_tool_calls c where ${visible} and c.source_id is not null
          group by c.source, c.source_id order by max(c.started_at) desc
          limit ${toolCallFilterChoices}`;
        const connections = yield* sql`select c.connection_id as id,
            (array_agg(c.connection_name order by c.started_at desc))[1] as name
          from local_tool_calls c where ${visible} and c.connection_id is not null
          group by c.connection_id order by max(c.started_at) desc limit ${toolCallFilterChoices}`;
        return {
          apps: yield* Schema.decodeUnknownEffect(
            Schema.Array(Schema.Struct({ id: AppId, name: Schema.String })),
          )(apps),
          agents: yield* Schema.decodeUnknownEffect(
            Schema.Array(Schema.Struct({ ...Choice.fields, source: ToolCallSource })),
          )(agents),
          connections: yield* Schema.decodeUnknownEffect(Schema.Array(Choice))(connections),
        };
      }).pipe(storageFailure);
      const agentIcons = yield* icons;
      const byName = (left: string | null, right: string | null) =>
        (left ?? "￿").localeCompare(right ?? "￿");
      const result: ToolCallFilters = {
        members: [],
        apps: [...choices.apps].sort((a, b) => byName(a.name, b.name)),
        agents: choices.agents
          .map((agent) => ({ ...agent, icon: agentIcons.get(agent.id) ?? null }))
          .sort((a, b) => byName(a.name, b.name)),
        connections: [...choices.connections].sort((a, b) => byName(a.name, b.name)),
        appRecords: yield* appRecords(
          executor,
          choices.apps.map(({ id }) => id),
        ),
      };
      return result;
    });

  return { list, filters };
};

const agentsOf = (oauth: LocalMcpOAuth) =>
  oauth.agents.pipe(
    Effect.tapError((error) => Effect.logWarning("Connected agents could not be read", error)),
    Effect.option,
  );

export const oauthAgentLookup =
  (oauth: LocalMcpOAuth): AgentLookup =>
  (grant) =>
    agentsOf(oauth).pipe(
      Effect.map((agents) => {
        const agent = Option.getOrUndefined(agents)?.find((each) => each.id === grant);
        if (agent === undefined) return undefined;
        return {
          name: agent.name,
          connection:
            agent.access.kind === "connection"
              ? { id: agent.access.connection, name: agent.access.name }
              : undefined,
        };
      }),
    );

export const oauthAgentIcons = (oauth: LocalMcpOAuth): AgentIcons =>
  agentsOf(oauth).pipe(
    Effect.map(
      (agents) =>
        new Map(
          (Option.getOrUndefined(agents) ?? []).flatMap((agent) =>
            agent.icon === null ? [] : [[agent.id as string, agent.icon] as const],
          ),
        ),
    ),
  );

export const localToolCallHandlers = (reads: ReturnType<typeof localToolCallReads>) =>
  HttpApiBuilder.group(DashboardApi, "toolCalls", (handlers) =>
    handlers
      .handle("list", ({ query }) => reads.list(query))
      .handle("filters", ({ query }) => reads.filters(query.range)),
  );
