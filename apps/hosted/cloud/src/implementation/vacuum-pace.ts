import { migrationFailed } from "@executor-js/hosted-server/migrations";
import { Duration, Effect, Schedule } from "effect";
import { SqlClient } from "effect/sql";

// external: a vacuum of a large table reads all of its indexes and can use the disk's whole
// throughput, which stalls other statements. It pauses this many milliseconds each time it has spent
// `vacuumCostLimit`. Three workers vacuum everything, so slow vacuums of three tables leave none for
// the small ones. The last three tables pause half as long, to keep that to some minutes.
export const vacuumPauses = {
  hosted_tool_calls: 20,
  executor_tool_search: 20,
  hosted_tool_call_accounts: 10,
  executor_scheduled_runs: 10,
  oauthRefreshToken: 10,
} as const;
export const vacuumCostLimit = 200;

type PacedTable = keyof typeof vacuumPauses;
export const pacedTables = Object.keys(vacuumPauses) as ReadonlyArray<PacedTable>;

// external: Postgres cancels an autovacuum that something has waited 1 second for, and the cancelled
// one starts over. Giving up sooner leaves it alone.
const lockTimeout = "500ms";

// external: overflow (TOAST) storage is vacuumed as a table of its own, by its table's settings unless
// it has one, and would hold another of the three workers. This setting is the default and keeps the
// server's pace.
const usualOverflow = "toast.autovacuum_enabled = true";

const setPace = (table: PacedTable) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`select set_config('lock_timeout', ${lockTimeout}, true)`;
        yield* sql.unsafe(`alter table public."${table}" set (
          autovacuum_vacuum_cost_delay = ${vacuumPauses[table]},
          autovacuum_vacuum_cost_limit = ${vacuumCostLimit},
          ${usualOverflow})`);
      }),
    );
  });

export const setMissingVacuumPaces = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const table of pacedTables) {
    const [found] = yield* sql<{ readonly tuned: boolean }>`
      select exists(
        select from unnest(coalesce(c.reloptions, '{}') || coalesce(t.reloptions, '{}')) option
        where starts_with(option, 'autovacuum_')) as tuned
      from pg_class c left join pg_class t on t.oid = c.reltoastrelid
      where c.oid = to_regclass(${`public."${table}"`})`;
    if (found === undefined || found.tuned) continue;
    yield* setPace(table).pipe(
      Effect.retry({
        times: 2,
        schedule: Schedule.spaced(Duration.seconds(1)),
        while: (error) => error.reason._tag === "LockTimeoutError",
      }),
      Effect.catchReason("SqlError", "LockTimeoutError", () =>
        Effect.logWarning(
          `${table} is busy, so its vacuum pace was not set. The next deploy tries again`,
        ),
      ),
    );
  }
}).pipe(Effect.mapError(migrationFailed("product")));
