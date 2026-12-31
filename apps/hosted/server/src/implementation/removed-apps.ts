import type { AppId, OwnerId } from "@executor-js/sdk/core";
import { Clock, Duration, Effect, Schema } from "effect";
import { SqlClient, type SqlError } from "effect/sql";
import { clearInGroups, firstOf, searchHistories, type History } from "./organization-history.ts";

const longestPass = "4 minutes";
const rowsPerPass = 100_000;
const appsPerPass = 1_000;

const Waiting = Schema.Tuple([Schema.Struct({ waiting: Schema.Int, overdue: Schema.Int })]);
const Removed = Schema.Array(Schema.Struct({ app: Schema.String }));

export const recordRemovedApp = (
  sql: SqlClient.SqlClient,
  { id, owner }: { readonly id: AppId; readonly owner: OwnerId },
) =>
  sql`insert into hosted_removed_apps (app, owner) values (${id}, ${owner})
    on conflict (app) do update set owner = excluded.owner, removed_at = excluded.removed_at`;

// external: at read committed, a check can't see an app that another transaction has yet to commit.
// Creating an app and erasing a group both lock the record, so one of them waits for the other.
export const lockRemovedApp = (sql: SqlClient.SqlClient, app: string) =>
  Effect.map(
    sql`select 1 from hosted_removed_apps where app = ${app} for update`,
    (rows) => rows.length > 0,
  );

const leftBehind = (sql: SqlClient.SqlClient, app: string): ReadonlyArray<History> => [
  {
    table: "executor_scheduled_runs",
    at: "started_at",
    finished: sql`app = ${app}`,
    orderedByIndex: sql`started_at`,
    rows: 200,
    pause: 500,
  },
  {
    // external: no index has an app's workflow runs by time, only by the parts of their unique key.
    table: "executor_workflow_runs",
    at: "app",
    first: "",
    finished: sql`app = ${app}`,
    orderedByIndex: sql`coalesce(actor, '')`,
    rows: 200,
    pause: 200,
  },
  ...searchHistories(
    sql,
    sql`select listing from executor_tool_search_listings where app = ${app}`,
  ),
];

// external: a transaction keeps to one connection, to the primary, so nothing here can come from a replica.
const whileRemoved = (
  sql: SqlClient.SqlClient,
  app: string,
  work: Effect.Effect<unknown, SqlError.SqlError>,
) =>
  sql.withTransaction(
    Effect.gen(function* () {
      if (!(yield* lockRemovedApp(sql, app))) return false;
      const present = yield* sql`select 1 from executor_apps where id = ${app}`;
      if (present.length > 0) return false;
      yield* work;
      return true;
    }),
  );

const lateWritesEnd = "1 hour";

const forget = (sql: SqlClient.SqlClient, app: string) =>
  Effect.gen(function* () {
    yield* sql`delete from executor_tool_search_listings l where l.app = ${app}
      and not exists (select 1 from executor_tool_search t where t.listing = l.listing)
      and not exists (select 1 from executor_tool_search_definitions d where d.listing = l.listing)`;
    yield* sql`delete from hosted_removed_apps where app = ${app}
      and removed_at < now() - ${lateWritesEnd}::interval
      and not exists (select 1 from executor_scheduled_runs where app = ${app})
      and not exists (select 1 from executor_workflow_runs where app = ${app})
      and not exists (select 1 from executor_tool_search_listings where app = ${app})`;
  });

const eraseLeftBehind = (sql: SqlClient.SqlClient, app: string, until: number, room: number) =>
  Effect.gen(function* () {
    let erased = 0;
    let finished = true;
    for (const history of leftBehind(sql, app)) {
      const before = erased;
      const stoppedAt = yield* clearInGroups(
        sql,
        history,
        until,
        firstOf(history),
        (rows, statement) =>
          erased + rows > room
            ? Effect.succeed(false)
            : Effect.tap(whileRemoved(sql, app, statement), (deleted) =>
                Effect.sync(() => {
                  if (deleted) erased += rows;
                }),
              ),
      );
      yield* Effect.annotateCurrentSpan({ [`executor.erased.${history.table}`]: erased - before });
      if (stoppedAt === null) continue;
      finished = false;
      break;
    }
    if (finished) finished = yield* whileRemoved(sql, app, forget(sql, app));
    yield* Effect.annotateCurrentSpan({ "executor.outcome": finished ? "erased" : "stopped" });
    return erased;
  }).pipe(
    Effect.withSpan("product.removed_apps.erase_app", { attributes: { "executor.app.id": app } }),
  );

export const eraseRemovedApps = (
  options: { readonly longestPass?: Duration.Input; readonly rowsPerPass?: number } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const until =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(options.longestPass ?? longestPass);
    const [{ waiting, overdue }] = yield* sql`select count(*)::int as waiting,
        count(*) filter (where removed_at < now() - interval '1 day')::int as overdue
      from hosted_removed_apps`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Waiting)));
    yield* Effect.annotateCurrentSpan({
      "executor.removed_apps.waiting": waiting,
      "executor.removed_apps.overdue": overdue,
    });
    if (overdue > 0)
      yield* Effect.logWarning("Rows of removed apps have waited more than a day to be erased", {
        apps: overdue,
      });
    const apps = yield* sql`select r.app from hosted_removed_apps r
      where not exists (select 1 from executor_apps a where a.id = r.app)
      order by r.removed_at, r.app limit ${appsPerPass}`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Removed)),
    );
    let room = options.rowsPerPass ?? rowsPerPass;
    for (const { app } of apps) {
      if (room <= 0 || (yield* Clock.currentTimeMillis) >= until) break;
      room -= yield* eraseLeftBehind(sql, app, until, room);
    }
  }).pipe(Effect.withSpan("product.removed_apps.erase"));
