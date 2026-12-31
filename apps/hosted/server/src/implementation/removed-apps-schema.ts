import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const migrateRemovedApps = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists hosted_removed_apps (
    app text primary key,
    owner text not null,
    removed_at timestamptz not null default now()
  )`;
});
