import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Deferred, Duration, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  pacedTables,
  setMissingVacuumPaces,
  vacuumCostLimit,
  vacuumPauses,
} from "../src/implementation/vacuum-pace.ts";
import { PostgresLog, scratchPostgres } from "../testing/scratch-postgres.ts";
import declarations from "./vacuum-pace.verifies.ts";

const ours = (table: (typeof pacedTables)[number]) => ({
  table: [
    `autovacuum_vacuum_cost_delay=${vacuumPauses[table]}`,
    `autovacuum_vacuum_cost_limit=${vacuumCostLimit}`,
  ],
  overflow: ["autovacuum_enabled=true"],
});
const none = { table: null, overflow: null };

const paces = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly name: string;
    readonly table: ReadonlyArray<string> | null;
    readonly overflow: ReadonlyArray<string> | null;
  }>`select c.relname as name, c.reloptions as "table", t.reloptions as overflow
    from pg_class c left join pg_class t on t.oid = c.reltoastrelid
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'`;
  return Object.fromEntries(rows.map(({ name, table, overflow }) => [name, { table, overflow }]));
});

const makeTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const table of [...pacedTables, "organization"])
    yield* sql.unsafe(`create table "${table}" (id integer, filler text)`);
});

const vacuuming = "an autovacuum worker holds the table";

// external: Postgres logs nothing when an autovacuum starts. Its worker also analyzes tables, under
// the same lock and cancelled the same way, and that step calls the function of an index.
const makeAutovacuumHold = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(`create function hold(integer) returns integer immutable language plpgsql as $$
      begin
        if (select backend_type from pg_stat_activity where pid = pg_backend_pid()) = 'autovacuum worker'
        then
          raise log '${vacuuming}';
          perform pg_sleep(600);
        end if;
        return $1;
      end $$`);
    yield* sql.unsafe(`create index on "${table}" (hold(id))`);
    yield* sql.unsafe(`insert into "${table}" select n from generate_series(1, 1000) n`);
  });

const worker = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* sql<{ readonly pid: number }>`select pid from pg_stat_activity
      where backend_type = 'autovacuum worker' and query like ${`%public.${table}`}`;
    return found?.pid;
  });

tests(declarations, {
  "sets-the-pace-and-keeps-one-set-by-hand": property(
    {
      byHand: Schema.Literals(["nothing", ...pacedTables]),
      part: Schema.Literals(["table", "overflow"]),
    },
    ({ byHand, part }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* setMissingVacuumPaces;
        expect(yield* paces).toEqual({});
        yield* makeTables;
        if (byHand !== "nothing")
          yield* sql.unsafe(`alter table "${byHand}" set (
            ${part === "table" ? "" : "toast."}autovacuum_vacuum_cost_delay = 2)`);
        const expected = {
          organization: none,
          ...Object.fromEntries(
            pacedTables.map((table) => [
              table,
              table === byHand
                ? { ...none, [part]: ["autovacuum_vacuum_cost_delay=2"] }
                : ours(table),
            ]),
          ),
        };
        yield* setMissingVacuumPaces;
        expect(yield* paces).toEqual(expected);
        yield* setMissingVacuumPaces;
        expect(yield* paces).toEqual(expected);
      }).pipe(Effect.provide(scratchPostgres), TestClock.withLive),
    { runs: 5 },
  ),
  "a-busy-table-is-left-for-the-next-deploy": property(
    { busy: Schema.Literals(pacedTables) },
    ({ busy }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { logged } = yield* PostgresLog;
        const started = yield* logged("a vacuum", (line) => line.includes(vacuuming));
        const ended = yield* logged("the end of that vacuum", (line) =>
          line.includes("canceling autovacuum task"),
        );
        yield* makeTables;
        yield* makeAutovacuumHold(busy);
        yield* Deferred.await(started);
        const vacuum = yield* worker(busy);
        expect(vacuum).toBeDefined();

        const waits: Array<number> = [];
        const use = Effect.andThen(
          sql.unsafe(`insert into "${busy}" values (0, '')`),
          sql.unsafe(`select from "${busy}" limit 1`),
        ).pipe(
          Effect.timed,
          Effect.map(([took]) => waits.push(Duration.toMillis(took))),
        );
        yield* Effect.raceFirst(setMissingVacuumPaces, Effect.forever(use));
        expect(waits.length).toBeGreaterThan(10);
        expect(Math.max(...waits)).toBeLessThan(400);
        expect(yield* worker(busy)).toBe(vacuum);
        expect((yield* paces)[busy]).toEqual(none);

        yield* sql`alter system set autovacuum = off`;
        yield* sql`select pg_reload_conf(), pg_cancel_backend(${vacuum ?? 0}::integer)`;
        yield* Deferred.await(ended);
        yield* setMissingVacuumPaces;
        expect(yield* paces).toEqual({
          organization: none,
          ...Object.fromEntries(pacedTables.map((table) => [table, ours(table)])),
        });
      }).pipe(Effect.provide(scratchPostgres), TestClock.withLive),
    { runs: 2 },
  ),
});
