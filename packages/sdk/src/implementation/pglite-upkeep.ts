import { Context, Duration, Effect } from "effect";
import { SqlClient, type SqlError } from "effect/sql";
import { repeatEvery } from "./repeating-job.ts";

export const DatabaseStored = Context.Reference<Effect.Effect<void>>("sdk/DatabaseStored", {
  defaultValue: () => Effect.void,
});

const pagesPerStep = 500;
const shortestPause = Duration.millis(50);

// external: PGlite runs one statement at a time and holds the whole server until it ends, so the
// server is left free for as long as each statement took.
const thenPause = <A, E, R>(statement: Effect.Effect<A, E, R>) =>
  statement.pipe(
    Effect.timed,
    Effect.flatMap(([took, value]) =>
      Effect.as(Effect.sleep(Duration.max(took, shortestPause)), value),
    ),
  );

// external: PGlite has no checkpointer process and PostgreSQL then ignores max_wal_size, so its
// write-ahead log grows until this statement or a restart, which has to replay all of it.
const checkpointWhenDue = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [log] = yield* sql<{ readonly due: boolean }>`select
    pg_wal_lsn_diff(pg_current_wal_insert_lsn(), redo_lsn) >= pg_size_bytes('32MB') as due
    from pg_control_checkpoint()`;
  if (log?.due === true) yield* thenPause(sql`checkpoint`);
}).pipe(Effect.withSpan("product.storage.checkpoint"));

// external: supervisors and Local's clients replace a server that is silent for too long. The mark
// stays on a table when the server ends during a statement on it, and the next server leaves that
// table out of its first pass, so a table that takes too long ends a server at most once a day.
const marked = <E, R>(table: string, statement: Effect.Effect<unknown, E, R>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const stored = yield* DatabaseStored;
    yield* thenPause(
      Effect.acquireUseRelease(
        sql`alter table ${sql(table)} set (autovacuum_enabled = false)`,
        () => Effect.andThen(stored, statement),
        () => Effect.asVoid(sql`alter table ${sql(table)} reset (autovacuum_enabled)`),
      ),
    );
    yield* checkpointWhenDue;
  });

interface Table {
  readonly id: number;
  readonly name: string;
  readonly cutOff: boolean;
  readonly backlog: boolean;
  readonly pages: number;
}

// external: VACUUM removes the dead rows from the pages and then from every index, all in one
// statement. Reading a page removes its dead rows too (heap_page_prune_opt), and an index built
// anew holds none, so after these steps the vacuum has little left to do.
const clearInSteps = (table: Table) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (let page = 0; page < table.pages; page += pagesPerStep) {
      yield* thenPause(sql`select count(*) from ${sql(table.name)}
        where ctid >= ${`(${page},0)`}::tid and ctid < ${`(${page + pagesPerStep},0)`}::tid`);
      yield* checkpointWhenDue;
    }
    const indexes = yield* sql<{ readonly name: string }>`select c.relname as name
      from pg_index i join pg_class c on c.oid = i.indexrelid
      where i.indrelid = ${table.id}::oid order by c.relname`;
    for (const { name } of indexes) yield* marked(table.name, sql`reindex index ${sql(name)}`);
  });

const upkeepOf = (table: Table) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    if (table.backlog) yield* clearInSteps(table);
    yield* marked(table.name, sql`vacuum ${sql(table.name)}`);
  }).pipe(
    Effect.catch((error: SqlError.SqlError) =>
      Effect.logWarning("Database vacuum failed", error).pipe(
        Effect.annotateLogs({ table: table.name }),
      ),
    ),
  );

// external: PGlite runs no autovacuum, so PostgreSQL reuses the space of dead rows only after
// this. `relallvisible` is zero until a table's first vacuum.
const vacuumTables = (afterStart: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<Table>`select c.oid::int as id, c.relname as name,
        ('autovacuum_enabled=false' = any(c.reloptions)) is true as "cutOff",
        pg_total_relation_size(c.oid) >= pg_size_bytes('16MB')
          and (c.relallvisible = 0 or s.n_dead_tup > c.reltuples / 5) is true as backlog,
        (pg_relation_size(c.oid) / 8192)::int as pages
      from pg_class c left join pg_stat_user_tables s on s.relid = c.oid
      where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace order by c.relname`;
    for (const table of tables)
      if (table.cutOff && afterStart)
        yield* Effect.logWarning(
          "The server ended during this table's vacuum; it is tried again in a day",
        ).pipe(Effect.annotateLogs({ table: table.name }));
      else yield* upkeepOf(table);
  }).pipe(Effect.withSpan("product.storage.vacuum"));

export const pgliteUpkeep = Effect.gen(function* () {
  yield* Effect.forkScoped(
    checkpointWhenDue.pipe(
      repeatEvery("1 hour", "Database checkpoint failed", { logCause: true }),
      Effect.delay("5 minutes"),
    ),
  );
  yield* Effect.forkScoped(
    vacuumTables(true).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Database vacuum failed", cause)),
      Effect.andThen(
        vacuumTables(false).pipe(
          Effect.delay("1 day"),
          repeatEvery("0 millis", "Database vacuum failed", { logCause: true }),
        ),
      ),
      Effect.delay("5 minutes"),
    ),
  );
});
