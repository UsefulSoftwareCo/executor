import { type App, AppId, Cursor, RequestInvalid, StorageError } from "@executor-js/sdk/core";
import { Clock, Effect, Option, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { type SqlClient, SqlError, type Statement } from "effect/sql";
import { HostedApi } from "../contracts/api.ts";
import { CurrentUserId } from "../contracts/auth.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { CurrentOrganization, OrganizationForbidden } from "../contracts/organization.ts";
import {
  ToolCallId,
  ToolCallLogBusy,
  ToolCallSource,
  ToolCallStatus,
  toolCallCountLimit,
  toolCallPage,
  toolCallWalk,
  type ToolCall,
  type ToolCallQuery,
  type ToolCallRange,
} from "../contracts/tool-call-log.ts";
import { currentOwner } from "./access.ts";
import { policyDatabase, visibleApps } from "./resource-policy.ts";
import {
  type CallMatch,
  type CallScope,
  callMatching,
  callScope,
  callStatus,
} from "./tool-call-log-matching.ts";
import {
  agentChoices,
  appChoices,
  connectionChoices,
  memberChoices,
  ownChoices,
} from "./tool-call-log-choices.ts";
import { inTurn } from "./tool-call-log-turns.ts";
import { countInSteps, findCalls, isWalking, ToolCallLogSteps } from "./tool-call-log-walk.ts";
import { toolCallRetentionDays } from "./tool-call-log.ts";

const rangeMillis: Record<ToolCallRange, number> = {
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
  "30d": 30 * 24 * 60 * 60_000,
};
const retentionMillis = toolCallRetentionDays * 24 * 60 * 60_000;

const readTimeout = `${toolCallWalk.statementMs}ms`;
const countTimeout = "1s";

const viewer = Effect.gen(function* () {
  const organization = yield* CurrentOrganization;
  const user = yield* CurrentUserId;
  if (user === undefined) return yield* new OrganizationForbidden();
  const member = organization.role === "member";
  return {
    organization: organization.organization,
    owner: organization.owner,
    user,
    member,
    own: member ? user : null,
  };
});

const bounded = <A, R>(
  organization: string,
  read: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>,
) =>
  Effect.gen(function* () {
    if ((yield* ToolCallLogSteps) !== undefined) return yield* read;
    const sql = yield* policyDatabase;
    return yield* inTurn(
      sql,
      organization,
      sql`set transaction isolation level repeatable read`.pipe(
        Effect.andThen(sql`set local statement_timeout = '${sql.literal(readTimeout)}'`),
      ),
      read,
    );
  }).pipe(
    Effect.mapError((error) =>
      SqlError.isSqlError(error)
        ? Schema.is(SqlError.StatementTimeoutError)(error.reason)
          ? new ToolCallLogBusy()
          : new StorageError()
        : Schema.is(StorageError)(error) || Schema.is(ToolCallLogBusy)(error)
          ? error
          : new StorageError(),
    ),
  );

const countedUpTo = (count: number | undefined, listed: number) =>
  count === undefined
    ? { total: listed, totalCapped: true }
    : { total: Math.min(count, toolCallCountLimit), totalCapped: count > toolCallCountLimit };

const countCalls = (sql: SqlClient.SqlClient, matching: Statement.Fragment, listed: number) =>
  sql
    .withTransaction(
      sql`set local statement_timeout = '${sql.literal(countTimeout)}'`.pipe(
        Effect.andThen(sql`select count(*)::int as count from (
          select 1 from hosted_tool_calls c where ${matching} limit ${toolCallCountLimit + 1}) t`),
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.NonEmptyArray(Schema.Struct({ count: Schema.Number }))),
        ),
        Effect.map(([{ count }]) => countedUpTo(count, listed)),
      ),
    )
    .pipe(
      Effect.catchIf(
        (error) =>
          SqlError.isSqlError(error) && Schema.is(SqlError.StatementTimeoutError)(error.reason),
        () => Effect.succeed(countedUpTo(undefined, listed)),
      ),
    );

const CursorParts = Schema.Struct({
  startedAt: Schema.String.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u),
  ),
  id: Schema.Union([ToolCallId, Schema.Literal("")]),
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
  user_id: NullableString,
  user_name: NullableString,
  user_email: NullableString,
  user_image: NullableString,
  user_member: Schema.Boolean,
  source: ToolCallSource,
  source_id: NullableString,
  source_name: NullableString,
  source_icon: NullableString,
  connection_id: NullableString,
  connection_name: NullableString,
  session_id: NullableString,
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
  decided_by: NullableString,
  decided_by_name: NullableString,
  decided_email: NullableString,
  decided_image: NullableString,
  decided_member: Schema.Boolean,
  decided_ms: Millis,
  duration_ms: Schema.NullOr(Schema.Number),
  accounts: Schema.fromJsonString(
    Schema.Array(Schema.Struct({ id: NullableString, name: NullableString })),
  ),
});
type CallRow = typeof CallRow.Type;

const decided = (row: CallRow): "pending" | "approved" | "denied" | "expired" => {
  switch (row.status) {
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

const toCall = (row: CallRow, named: (app: AppId) => boolean): ToolCall => ({
  id: row.id,
  startedAt: new Date(row.started_ms),
  member:
    row.user_id === null && row.user_name === null
      ? null
      : {
          id: row.user_id,
          member: row.user_member,
          name: row.user_name,
          email: row.user_email,
          image: row.user_image,
        },
  source: { kind: row.source, id: row.source_id, name: row.source_name, icon: row.source_icon },
  connection:
    row.connection_id === null ? null : { id: row.connection_id, name: row.connection_name },
  session: row.session_id,
  run: null,
  app: { id: row.app_id, name: named(row.app_id) ? row.app_name : null },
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
          decision: decided(row),
          expiresAt: new Date(row.expires_ms),
          decidedBy:
            row.decided_by === null && row.decided_by_name === null
              ? null
              : {
                  id: row.decided_by,
                  member: row.decided_member,
                  name: row.decided_by_name,
                  email: row.decided_email,
                  image: row.decided_image,
                },
          decidedAt: row.decided_ms === null ? null : new Date(row.decided_ms),
        },
  durationMs: row.duration_ms,
  version: row.version_id,
});

const usableApps = (ids: ReadonlyArray<AppId>) =>
  Effect.gen(function* () {
    const unique = [...new Set(ids)];
    if (unique.length === 0) {
      const none: ReadonlyArray<App> = [];
      return none;
    }
    const executor = yield* Effect.flatten(HostedExecutor);
    return yield* visibleApps(
      yield* executor.apps.list({ owner: yield* currentOwner, ids: unique }),
    );
  });
const namedFor = (member: boolean, usable: ReadonlyArray<App>) => {
  const ids = new Set(usable.map((app) => app.id));
  return (app: AppId) => !member || ids.has(app);
};

export const listCalls = (query: ToolCallQuery) =>
  Effect.gen(function* () {
    const access = yield* viewer;
    const sql = yield* policyDatabase;
    const now = yield* Clock.currentTimeMillis;
    const nowText = new Date(now).toISOString();
    const limit = query.limit ?? toolCallPage.default;
    const search = query.search?.trim() ?? "";
    const reference = Schema.is(ToolCallId)(search) ? search : null;
    const cursor =
      query.cursor === undefined ? undefined : Option.getOrUndefined(readCursor(query.cursor));
    if (query.cursor !== undefined && cursor === undefined)
      return yield* new RequestInvalid({ part: "query" });
    const status = callStatus(sql, nowText);
    const since = new Date(now - rangeMillis[query.range ?? "7d"]).toISOString();
    const kept = new Date(now - retentionMillis).toISOString();
    const pattern = reference === null && search !== "" ? containing(search) : null;
    const scope: CallScope = {
      organization: access.organization,
      onlyUser: access.own,
      keptSince: kept,
    };
    const shown = sql`(a.owner_id = ${access.user})`;
    const named =
      pattern === null || !access.member
        ? null
        : yield* bounded(
            access.organization,
            sql`select distinct c.app_id as id from hosted_tool_calls c
              where ${callScope(sql, scope)} and c.started_at >= ${since}::timestamptz
                and c.app_name ilike ${pattern}`.pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: AppId }))),
              ),
            ),
          ).pipe(
            Effect.flatMap((rows) => usableApps(rows.map((row) => row.id))),
            Effect.map((apps) => JSON.stringify(apps.map((app) => app.id))),
          );
    const match: CallMatch =
      reference !== null
        ? { reference }
        : {
            filters: {
              since,
              member: query.member,
              app: query.app,
              tool: query.tool,
              kind: query.kind,
              status: query.status,
              source: query.source,
              agent: query.agent,
              connection: query.connection,
              session: query.session,
              run: query.run,
            },
            search:
              pattern === null
                ? undefined
                : { ilikePattern: pattern, viewer: access.user, nameableAppsJson: named },
          };
    const matching = callMatching(sql, { scope, now: nowText, match });
    const steps = yield* ToolCallLogSteps;
    const read = Effect.gen(function* () {
      const found = yield* findCalls(
        sql,
        { scope, now: nowText, match, after: cursor, limit },
        steps,
      );
      const rows = yield* sql`select c.id,
          (extract(epoch from c.started_at) * 1000)::float8 as started_ms,
          to_char(c.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as started_text,
          c.user_id, c.user_name, case when um.id is null then null else u.email end as user_email,
          case when um.id is null then null else u.image end as user_image,
          um.id is not null as user_member,
          c.source, c.source_id, c.source_name,
          (select oc.icon from "mcpGrant" g join "oauthClient" oc on oc."clientId" = g."clientId"
            where c.source = 'agent' and g.id = c.source_id) as source_icon,
          c.connection_id, c.connection_name,
          c.session_id, c.run_id,
          c.app_id, c.app_name, c.version_id, c.tool, c.kind, ${status} as status,
          c.error_type, c.status_code, c.approval_id,
          (extract(epoch from c.approval_expires_at) * 1000)::float8 as expires_ms,
          c.decided_by, c.decided_by_name,
          case when dm.id is null then null else d.email end as decided_email,
          case when dm.id is null then null else d.image end as decided_image,
          dm.id is not null as decided_member,
          (extract(epoch from coalesce(c.decided_at,
            case when ${status} = 'expired' then c.approval_expires_at end)) * 1000)::float8
            as decided_ms,
          c.duration_ms,
          coalesce((select json_agg(json_build_object(
                'id', case when ${shown} then a.account_id end,
                'name', case when ${shown} then a.account_name end)
              order by ${shown} desc, case when ${shown} then a.account_name end)
            from hosted_tool_call_accounts a where a.call_id = c.id), '[]'::json)::text as accounts
        from hosted_tool_calls c
        left join "user" u on u.id = c.user_id
        left join member um on um."organizationId" = c.organization_id and um."userId" = c.user_id
        left join "user" d on d.id = c.decided_by
        left join member dm on dm."organizationId" = c.organization_id and dm."userId" = c.decided_by
        where ${callScope(sql, scope)} and ${found.ids.length === 0 ? sql`false` : sql.in("c.id", found.ids)}
          ${steps === undefined ? sql`` : sql`and ${matching}`}
        order by c.started_at desc, c.id desc`;
      const page = yield* Schema.decodeUnknownEffect(Schema.Array(CallRow))(rows);
      const runIds = [...new Set(page.flatMap((row) => (row.run_id === null ? [] : [row.run_id])))];
      const runs =
        runIds.length === 0
          ? []
          : yield* sql`select c.run_id as id, count(*)::int as calls from hosted_tool_calls c
              where ${callScope(sql, scope)} and ${sql.in("c.run_id", runIds)}
              group by c.run_id`.pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(
                  Schema.Array(Schema.Struct({ id: Schema.String, calls: Schema.Number })),
                ),
              ),
            );
      const counted =
        cursor === undefined && found.next === undefined
          ? { total: page.length, totalCapped: false }
          : steps === undefined
            ? found.walked
              ? { total: page.length, totalCapped: true }
              : yield* countCalls(sql, matching, page.length)
            : found.searchedTo !== undefined || isWalking(cursor)
              ? { total: page.length, totalCapped: true }
              : countedUpTo(
                  yield* countInSteps(
                    sql,
                    { scope, now: nowText, match },
                    toolCallCountLimit + 1,
                    steps,
                  ),
                  page.length,
                );
      return { found, page, runs, counted };
    });
    const { found, page, runs, counted } = yield* bounded(access.organization, read);
    const usable = yield* usableApps(page.map((row) => row.app_id));
    const told = namedFor(access.member, usable);
    const runCalls = new Map(runs.map((run) => [run.id, run.calls]));
    return {
      items: page.map((row) => ({
        ...toCall(row, told),
        run: row.run_id === null ? null : { id: row.run_id, calls: runCalls.get(row.run_id) ?? 1 },
      })),
      ...(found.next === undefined ? {} : { next: cursorOf(found.next.startedAt, found.next.id) }),
      ...(found.searchedTo === undefined ? {} : { searchedTo: new Date(found.searchedTo) }),
      ...counted,
      apps: usable,
    };
  });

const Choice = Schema.Struct({ id: Schema.String, name: NullableString });
export const listFilters = (range: ToolCallRange | undefined) =>
  Effect.gen(function* () {
    const access = yield* viewer;
    const sql = yield* policyDatabase;
    const now = yield* Clock.currentTimeMillis;
    const since = new Date(now - rangeMillis[range ?? "7d"]).toISOString();
    const scope = { organization: access.organization, since };
    const statements =
      access.own === null
        ? {
            members: memberChoices(sql, scope, (yield* ToolCallLogSteps) !== undefined),
            apps: appChoices(sql, scope),
            connections: connectionChoices(sql, scope),
          }
        : ownChoices(sql, scope, access.own);
    const read = Effect.gen(function* () {
      const members = yield* statements.members;
      const apps = yield* statements.apps;
      const agents = yield* agentChoices(sql, scope, access.own);
      const connections = yield* statements.connections;
      return {
        members: yield* Schema.decodeUnknownEffect(
          Schema.Array(
            Schema.Struct({ ...Choice.fields, email: NullableString, image: NullableString }),
          ),
        )(members),
        apps: yield* Schema.decodeUnknownEffect(
          Schema.Array(Schema.Struct({ id: AppId, name: Schema.String })),
        )(apps),
        agents: yield* Schema.decodeUnknownEffect(
          Schema.Array(
            Schema.Struct({ ...Choice.fields, source: ToolCallSource, icon: NullableString }),
          ),
        )(agents),
        connections: yield* Schema.decodeUnknownEffect(Schema.Array(Choice))(connections),
      };
    });
    const choices = yield* bounded(access.organization, read);
    const usable = yield* usableApps(choices.apps.map(({ id }) => id));
    const named = namedFor(access.member, usable);
    const byName = (left: string | null, right: string | null) =>
      (left ?? "￿").localeCompare(right ?? "￿");
    return {
      members: [...choices.members].sort((a, b) => byName(a.name, b.name)),
      apps: choices.apps
        .map((app) => ({ id: app.id, name: named(app.id) ? app.name : null }))
        .sort((a, b) => byName(a.name, b.name)),
      agents: [...choices.agents].sort((a, b) => byName(a.name, b.name)),
      connections: [...choices.connections].sort((a, b) => byName(a.name, b.name)),
      appRecords: usable,
    };
  });

export const hostedToolCallHandlers = HttpApiBuilder.group(HostedApi, "toolCalls", (handlers) =>
  handlers
    .handle("list", ({ query }) => listCalls(query))
    .handle("filters", ({ query }) => listFilters(query.range)),
);
