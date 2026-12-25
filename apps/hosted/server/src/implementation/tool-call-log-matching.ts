import type { ToolCallKindFilter } from "@executor-js/sdk/tool-call-log";
import type { Statement } from "effect/sql";

export interface CallScope {
  readonly organization: string;
  readonly onlyUser: string | null;
  readonly keptSince: string;
}

export interface CallFilters {
  readonly since: string;
  readonly member?: string | undefined;
  readonly app?: string | undefined;
  readonly tool?: string | undefined;
  readonly kind?: ToolCallKindFilter | undefined;
  readonly status?: string | undefined;
  readonly source?: string | undefined;
  readonly agent?: string | undefined;
  readonly connection?: string | undefined;
  readonly session?: string | undefined;
  readonly run?: string | undefined;
}

export interface CallSearch {
  readonly ilikePattern: string;
  readonly viewer: string;
  readonly nameableAppsJson: string | null;
}

export type CallMatch =
  | { readonly reference: string }
  | { readonly filters: CallFilters; readonly search?: CallSearch | undefined };

export interface CallAfter {
  readonly startedAt: string;
  readonly id: string;
}

export const callScope = (sql: Statement.Constructor, scope: CallScope): Statement.Fragment =>
  sql.and([
    sql`c.organization_id = ${scope.organization}`,
    ...(scope.onlyUser === null ? [] : [sql`c.user_id = ${scope.onlyUser}`]),
    sql`c.started_at >= ${scope.keptSince}::timestamptz`,
  ]);

export const callStatus = (sql: Statement.Constructor, now: string): Statement.Fragment =>
  sql`(case when c.status = 'awaiting-approval'
    and c.approval_expires_at <= ${now}::timestamptz then 'expired' else c.status end)`;

const storedStatuses: Readonly<Record<string, string>> = {
  failed: "c.status = 'failed'",
  denied: "c.status = 'denied'",
  "awaiting-approval": "c.status = 'awaiting-approval'",
  expired: "c.status in ('expired', 'awaiting-approval')",
};

// external: Postgres uses a partial index only when the query's own text implies its condition.
const storedStatus = (
  sql: Statement.Constructor,
  status: string | undefined,
): ReadonlyArray<Statement.Fragment> =>
  status !== undefined && Object.hasOwn(storedStatuses, status)
    ? [sql`${sql.literal(storedStatuses[status] ?? "true")}`]
    : [];

const equal = (
  sql: Statement.Constructor,
  column: Statement.Fragment,
  value: string | undefined,
): ReadonlyArray<Statement.Fragment> => (value === undefined ? [] : [sql`${column} = ${value}`]);

// external: Postgres knows how common each kind is in the column, but not in an expression over it.
const storedKind = (
  sql: Statement.Constructor,
  kind: ToolCallKindFilter | undefined,
): ReadonlyArray<Statement.Fragment> =>
  kind === "unrecorded" ? [sql`c.kind is null`] : equal(sql, sql`c.kind`, kind);

const namedAccount = (sql: Statement.Constructor, search: CallSearch): Statement.Fragment =>
  sql`a.call_id = c.id and a.owner_id = ${search.viewer}
    and a.account_name ilike ${search.ilikePattern}`;

// external: written as exists(), Postgres may answer this by first reading every organization's
// accounts. A limited select can only be looked up call by call.
const searching = (
  sql: Statement.Constructor,
  search: CallSearch,
  accountsJoined: boolean,
): Statement.Fragment => {
  const pattern = search.ilikePattern;
  const appNamed =
    search.nameableAppsJson === null
      ? sql`c.app_name ilike ${pattern}`
      : sql`(c.app_name ilike ${pattern}
          and c.app_id in (select jsonb_array_elements_text(${search.nameableAppsJson}::jsonb)))`;
  return sql`(c.tool ilike ${pattern} or ${appNamed}
    or c.user_name ilike ${pattern} or c.source_name ilike ${pattern}
    or ${
      accountsJoined
        ? sql`a.call_id is not null`
        : sql`(select true from hosted_tool_call_accounts a where ${namedAccount(sql, search)} limit 1)`
    })`;
};

interface Matching {
  readonly scope: CallScope;
  readonly now: string;
  readonly match: CallMatch;
  readonly after?: CallAfter | undefined;
}

export const callMatching = (
  sql: Statement.Constructor,
  options: Matching,
  accountsJoined = false,
): Statement.Fragment => {
  const { match } = options;
  const narrowed: ReadonlyArray<Statement.Fragment> =
    "reference" in match
      ? [sql`c.id = ${match.reference}`]
      : [
          sql`c.started_at >= ${match.filters.since}::timestamptz`,
          ...equal(sql, sql`c.user_id`, match.filters.member),
          ...equal(sql, sql`c.app_id`, match.filters.app),
          ...equal(sql, sql`c.tool`, match.filters.tool),
          ...storedKind(sql, match.filters.kind),
          ...storedStatus(sql, match.filters.status),
          ...equal(sql, callStatus(sql, options.now), match.filters.status),
          ...equal(sql, sql`c.source`, match.filters.source),
          ...equal(sql, sql`c.source_id`, match.filters.agent),
          ...equal(sql, sql`c.connection_id`, match.filters.connection),
          ...equal(sql, sql`c.session_id`, match.filters.session),
          ...equal(sql, sql`c.run_id`, match.filters.run),
          ...(match.search === undefined ? [] : [searching(sql, match.search, accountsJoined)]),
        ];
  return sql.and([
    callScope(sql, options.scope),
    ...narrowed,
    ...(options.after === undefined
      ? []
      : [
          sql`(c.started_at, c.id) < (${options.after.startedAt}::timestamptz, ${options.after.id})`,
        ]),
  ]);
};

// external: Postgres never shares a correlated exists() between parallel workers, but it does share
// a join, so the accounts are joined where every call in a stretch is going to be checked.
export const matchingCalls = (
  sql: Statement.Constructor,
  options: Matching,
  startedFrom: string | undefined,
): Statement.Fragment => {
  const search = "filters" in options.match ? options.match.search : undefined;
  const joined = search !== undefined;
  return sql`(select ${joined ? sql`distinct` : sql``} c.id, c.started_at from hosted_tool_calls c
    ${joined ? sql`left join hosted_tool_call_accounts a on ${namedAccount(sql, search)}` : sql``}
    where ${callMatching(sql, options, joined)}
      ${startedFrom === undefined ? sql`` : sql`and c.started_at >= ${startedFrom}::timestamptz`})`;
};
