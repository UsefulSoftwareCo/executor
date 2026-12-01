import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/** A `.ts` migration: an Effect, as Effect's own migrator loads them. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL,
    at INTEGER NOT NULL
  )`;
});
