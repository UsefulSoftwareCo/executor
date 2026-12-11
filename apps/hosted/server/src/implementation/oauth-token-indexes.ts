import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Connection } from "effect/sql/SqlConnection";

// external: Better Auth leaves "referenceId" unindexed and keeps tokens after they expire.
const indexes = [
  {
    name: "oauthAccessToken_referenceId_expiresAt_idx",
    table: "oauthAccessToken",
    definition: `("referenceId", "expiresAt")`,
  },
  {
    name: "oauthAccessToken_referenceId_createdAt_idx",
    table: "oauthAccessToken",
    definition: `("referenceId", "createdAt")`,
  },
  {
    name: "oauthRefreshToken_referenceId_live_idx",
    table: "oauthRefreshToken",
    definition: `("referenceId", "expiresAt") where revoked is null`,
  },
  {
    name: "oauthRefreshToken_referenceId_createdAt_idx",
    table: "oauthRefreshToken",
    definition: `("referenceId", "createdAt")`,
  },
  {
    name: "oauthConsent_referenceId_idx",
    table: "oauthConsent",
    definition: `("referenceId")`,
  },
] as const;

const create = (index: (typeof indexes)[number], concurrently: boolean) =>
  `create index ${concurrently ? "concurrently " : ""}if not exists "${index.name}" on public."${index.table}" ${index.definition}`;

const indexState = `
  select i.indisvalid as valid from pg_index i
  join pg_class c on c.oid = i.indexrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = $1`;

// external: Postgres locks the table against writes before "if not exists" finds the index.
export const migrateOAuthTokenIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const index of indexes) {
    const [state] = yield* sql.unsafe<{ readonly valid: boolean }>(indexState, [index.name]);
    if (state?.valid !== true) yield* sql.unsafe(create(index, false));
  }
});

// external: Postgres builds an index without blocking writes only outside a transaction.
export const buildOAuthTokenIndexesConcurrently = (connection: Connection) =>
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
      yield* run(create(index, true));
    }
  });
