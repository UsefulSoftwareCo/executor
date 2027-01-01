import { Array, Clock, Duration, Effect, Schema } from "effect";
import type { SqlClient, SqlError, Statement } from "effect/sql";
import { organizationOwner, type OrganizationId } from "../contracts/organization.ts";
import type { OrganizationHistoryPosition } from "../contracts/organization-removal.ts";

const rowsPerRead = 5_000;
const largeTablePages = 65_536;
const slowStatement = 500;
const pausePerSlowWork = 10;
const longestPause = 60_000;
const pauseForVacuum = "30 seconds";
export const longestHistoryTurn = "5 minutes";

const Oldest = Schema.Array(Schema.Struct({ id: Schema.String, at: Schema.String }));

export interface History {
  readonly table: string;
  readonly at: string;
  readonly first?: string;
  readonly finished: Statement.Fragment;
  readonly orderedByIndex?: Statement.Fragment;
  readonly rows: number;
  readonly pause: number;
}

// external: a tool's whole description is stored in its row, so fewer rows are as much to delete.
export const searchHistories = (
  sql: SqlClient.SqlClient,
  listings: Statement.Fragment,
): ReadonlyArray<History> =>
  [
    { table: "executor_tool_search", rows: 100 },
    { table: "executor_tool_search_definitions", rows: 200 },
  ].map(({ table, rows }) => ({
    table,
    at: "listing",
    first: "",
    finished: sql`listing = any(array(${listings}))`,
    orderedByIndex: sql`listing`,
    rows,
    pause: 200,
  }));

const histories = (
  sql: SqlClient.SqlClient,
  organization: OrganizationId,
): ReadonlyArray<History> => {
  const owner = organizationOwner(organization);
  return [
    {
      // external: these rows lie scattered, so each one deleted changes another page on the disk.
      table: "executor_scheduled_runs",
      at: "started_at",
      finished: sql`owner = ${owner} and status not in ('running', 'ready', 'awaiting-approval')`,
      orderedByIndex: sql`started_at`,
      rows: 200,
      pause: 500,
    },
    {
      table: "executor_workflow_runs",
      at: "created_at",
      finished: sql`owner = ${owner} and status not in ('queued', 'running')`,
      rows: 200,
      pause: 200,
    },
    {
      table: "hosted_tool_calls",
      at: "started_at",
      // external: written this way, only an index that starts with the organization has this order.
      finished: sql`organization_id = any(array[${organization}])`,
      orderedByIndex: sql`organization_id desc, started_at`,
      rows: 200,
      pause: 2_000,
    },
    ...searchHistories(
      sql,
      sql`select l.listing from executor_apps a
        join executor_tool_search_listings l on l.app = a.id where a.owner = ${owner}`,
    ),
    {
      // external: for each version deleted, Postgres looks through the apps that could still run it.
      table: "executor_deployments",
      at: "created_at",
      finished: sql`owner = ${owner} and not exists (select 1 from executor_apps app
          where app.active_deployment = executor_deployments.id)
        and not exists (select 1 from executor_workflow_runs run
          where run.deployment = executor_deployments.id and run.status in ('queued', 'running'))`,
      rows: 10,
      pause: 1_000,
    },
  ];
};

export const firstOf = ({ first }: History) => first ?? "-infinity";

// external: this role sees which process vacuums but not which table; the lock it holds names the table.
const vacuumOfLargeTable = (sql: SqlClient.SqlClient) =>
  Effect.map(
    sql`select 1 from pg_stat_progress_vacuum v
      join pg_locks l on l.pid = v.pid and l.mode = 'ShareUpdateExclusiveLock'
      join pg_class c on c.oid = l.relation
      where l.database = (select oid from pg_database where datname = current_database())
        and c.relpages >= ${largeTablePages} limit 1`,
    (rows) => rows.length > 0,
  );

// external: without sorting, Postgres has to read the rows through the index that has their order.
const withoutSorting = <A, E, R>(sql: SqlClient.SqlClient, read: Effect.Effect<A, E, R>) =>
  sql.withTransaction(
    sql`select set_config('enable_sort', 'off', true),
      set_config('enable_incremental_sort', 'off', true)`.pipe(Effect.andThen(read)),
  );

// external: with the record, Postgres looks for the organization's calls. Its statistics can still
// count the ones that are gone and make it read the whole table instead of using the index.
export const deleteOrganizationRecord = (sql: SqlClient.SqlClient, organization: OrganizationId) =>
  sql.withTransaction(
    sql`select set_config('enable_seqscan', 'off', true),
      set_config('enable_bitmapscan', 'off', true), set_config('jit', 'off', true),
      set_config('plan_cache_mode', 'force_custom_plan', true)`.pipe(
      Effect.andThen(sql`delete from organization where id = ${organization}`),
      Effect.asVoid,
    ),
  );

type GroupDelete = (
  rows: number,
  statement: Effect.Effect<unknown, SqlError.SqlError>,
) => Effect.Effect<boolean, SqlError.SqlError>;

export const clearInGroups = (
  sql: SqlClient.SqlClient,
  { table, at, finished, orderedByIndex, rows: perStatement, pause }: History,
  until: number,
  start: string,
  deleteGroup: GroupDelete = (_rows, statement) => Effect.as(statement, true),
) =>
  Effect.gen(function* () {
    let from = start;
    for (;;) {
      while (yield* vacuumOfLargeTable(sql)) {
        if ((yield* Clock.currentTimeMillis) >= until) return from;
        yield* Effect.sleep(pauseForVacuum);
      }
      const read = sql`select id, ${sql(at)}::text as at from ${sql(table)}
        where ${finished} and ${sql(at)} >= ${from}
        order by ${orderedByIndex ?? sql(at)} limit ${rowsPerRead}`;
      const oldest = yield* (orderedByIndex === undefined ? read : withoutSorting(sql, read)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Oldest)),
      );
      for (const rows of Array.chunksOf(oldest, perStatement)) {
        from = rows[0]?.at ?? from;
        if ((yield* Clock.currentTimeMillis) >= until) return from;
        const [took, deleted] = yield* deleteGroup(
          rows.length,
          sql`delete from ${sql(table)} where ${sql.in(
            "id",
            rows.map(({ id }) => id),
          )}`,
        ).pipe(Effect.timed);
        if (!deleted) return from;
        const work = Duration.toMillis(took);
        yield* Effect.sleep(
          work < slowStatement ? pause : Math.min(longestPause, pausePerSlowWork * work),
        );
      }
      const first = oldest.at(0);
      if (first === undefined || oldest.length < rowsPerRead) return null;
      // external: reading once past the deleted rows marks them in the index, so later reads skip them.
      from = first.at;
    }
  });

export const clearOrganizationHistory = (
  sql: SqlClient.SqlClient,
  organization: OrganizationId,
  longestTurn: Duration.Input,
  position?: OrganizationHistoryPosition,
) =>
  Effect.gen(function* () {
    const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(longestTurn);
    const all = histories(sql, organization);
    const first = Math.max(
      0,
      all.findIndex(({ table }) => table === position?.table),
    );
    // external: Postgres steps over deleted rows one by one until a vacuum, so a turn never starts over.
    for (const history of all.slice(first)) {
      const start = history.table === position?.table ? position.from : firstOf(history);
      const from = yield* clearInGroups(sql, history, until, start);
      if (from !== null) return { table: history.table, from };
    }
    return null;
  }).pipe(Effect.withSpan("organization.removal.history"));
