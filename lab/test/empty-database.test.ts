import { PGlite } from "@electric-sql/pglite";
import { expect } from "@effect/vitest";
import { emptyDatabase, emptyPglite, property, tests } from "@executor-js/lab";
import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import declarations from "./empty-database.verifies.ts";

const tables = `select format('%I.%I', schemaname, tablename) as name from pg_tables
  where schemaname not in ('pg_catalog', 'information_schema') order by 1`;
const contents = async (database: PGlite) => {
  const rows = async (statement: string) => (await database.query(statement)).rows;
  return {
    version: await rows("select version()"),
    settings: await rows("select name, setting from pg_settings order by name"),
    databases: await rows(
      "select datname, datcollate, datctype, encoding from pg_database order by datname",
    ),
    roles: await rows("select rolname, rolsuper from pg_roles order by rolname"),
    schemas: await rows("select nspname from pg_namespace order by nspname"),
    extensions: await rows("select extname, extversion from pg_extension order by extname"),
    relations: await rows(
      "select relnamespace::regnamespace::text as schema, relname, relkind from pg_class order by 1, 2",
    ),
    tables: await rows(tables),
  };
};

tests(declarations, {
  "same-as-a-new-database": property(
    {},
    () =>
      Effect.gen(function* () {
        const prepared = yield* emptyPglite;
        const created = yield* Effect.acquireRelease(
          Effect.promise(() => PGlite.create()),
          (database) => Effect.promise(() => database.close()),
        );
        const [held, expected] = yield* Effect.promise(() =>
          Promise.all([contents(prepared), contents(created)]),
        );
        expect(held).toEqual(expected);
        expect(held.tables).toEqual([]);
      }),
    { runs: 1 },
  ),
  "each-database-is-its-own": property(
    { rows: Schema.Array(Schema.Int).check(Schema.isBetweenLength(1, 4)) },
    ({ rows }) =>
      Effect.gen(function* () {
        const open = Layer.build(emptyDatabase()).pipe(
          Effect.flatMap((services) => SqlClient.SqlClient.pipe(Effect.provide(services))),
        );
        const [written, beside] = yield* Effect.all([open, open], { concurrency: 2 });
        for (const opened of [written, beside]) expect(yield* opened.unsafe(tables)).toEqual([]);
        yield* written`create table kept (value integer not null)`;
        for (const row of rows) yield* written`insert into kept (value) values (${row})`;
        const later = yield* open;
        for (const other of [beside, later]) expect(yield* other.unsafe(tables)).toEqual([]);
        expect(yield* written`select value from kept`).toHaveLength(rows.length);
      }),
    { runs: 2 },
  ),
});
