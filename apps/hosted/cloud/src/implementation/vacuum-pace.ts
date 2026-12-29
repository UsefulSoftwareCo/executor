import { migrationFailed } from "@executor-js/hosted-server/migrations";
import { Duration, Effect, Schedule } from "effect";
import { SqlClient } from "effect/sql";

export const pacedTables = ["hosted_tool_calls", "executor_tool_search"] as const;

// external: a vacuum of a large table reads all of its indexes and can use the disk's whole
// throughput, which stalls other statements. It pauses this long each time it has spent this much.
export const vacuumPace = { delayMillis: 20, costLimit: 200 };

// external: Postgres cancels an autovacuum that something has waited 1 second for, and the cancelled
// one starts over. Giving up sooner leaves it alone.
const lockTimeout = "500ms";

// external: overflow (TOAST) storage is vacuumed as a table of its own, by its table's settings unless
// it has one. Three workers vacuum everything, so with it slow too, none might be left for the small
// tables that need a vacuum every minute. This setting is the default and keeps the server's pace.
const usualOverflow = "toast.autovacuum_enabled = true";

const setPace = (table: (typeof pacedTables)[number]) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`select set_config('lock_timeout', ${lockTimeout}, true)`;
        yield* sql.unsafe(`alter table public."${table}" set (
          autovacuum_vacuum_cost_delay = ${vacuumPace.delayMillis},
          autovacuum_vacuum_cost_limit = ${vacuumPace.costLimit},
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
      where c.oid = to_regclass(${`public.${table}`})`;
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
