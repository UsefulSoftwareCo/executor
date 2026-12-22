import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { createIndex, indexState } from "./concurrent-indexes.ts";

// external: Better Auth leaves "referenceId" unindexed and keeps tokens after they expire.
export const oauthTokenIndexes = [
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

// external: Postgres locks the table against writes before "if not exists" finds the index.
export const migrateOAuthTokenIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const index of oauthTokenIndexes) {
    const [state] = yield* sql.unsafe<{ readonly valid: boolean }>(indexState, [index.name]);
    if (state?.valid !== true) yield* sql.unsafe(createIndex(index, false));
  }
});
