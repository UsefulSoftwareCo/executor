import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE mailboxes (
    user_id TEXT PRIMARY KEY,
    email TEXT,
    watch_expires_at INTEGER
  )`;
  yield* sql`CREATE INDEX mailboxes_by_email ON mailboxes (email)`;
  yield* sql`CREATE TABLE triaged (
    user_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    archived INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (user_id, message_id)
  )`;
});
