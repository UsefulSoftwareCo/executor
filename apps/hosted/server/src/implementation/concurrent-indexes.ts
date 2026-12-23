import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Connection } from "effect/sql/SqlConnection";

export interface TableIndex {
  readonly name: string;
  readonly table: string;
  readonly definition: string;
}

export const createIndex = (index: TableIndex, concurrently: boolean) =>
  `create index ${concurrently ? "concurrently " : ""}if not exists "${index.name}" on public."${index.table}" ${index.definition}`;

export const indexState = `
  select i.indisvalid as valid from pg_index i
  join pg_class c on c.oid = i.indexrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = $1`;

// external: Postgres locks the table against writes before "if not exists" finds the index.
export const createMissingIndexes = (indexes: ReadonlyArray<TableIndex>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const index of indexes) {
      const [state] = yield* sql.unsafe<{ readonly valid: boolean }>(indexState, [index.name]);
      if (state?.valid !== true) yield* sql.unsafe(createIndex(index, false));
    }
  });

// external: Postgres builds an index without blocking writes only outside a transaction.
export const buildConcurrently = (connection: Connection, indexes: ReadonlyArray<TableIndex>) =>
  Effect.gen(function* () {
    const run = (statement: string, params: ReadonlyArray<unknown> = []) =>
      connection.executeUnprepared(statement, params, undefined);
    for (const index of indexes) {
      const [table] = yield* run(`select to_regclass($1) is not null as present`, [
        `public."${index.table}"`,
      ]);
      if (table?.present !== true) continue;
      const [state] = yield* run(indexState, [index.name]);
      if (state?.valid === true) continue;
      // external: a failed concurrent build leaves an invalid index that "if not exists" keeps.
      if (state !== undefined) yield* run(`drop index concurrently public."${index.name}"`);
      yield* run(createIndex(index, true));
    }
  });
