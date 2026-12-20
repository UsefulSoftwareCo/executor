import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE subscriptions (
      owner_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      subscription_id TEXT NOT NULL,
      webhook_id TEXT NOT NULL,
      PRIMARY KEY (owner_id, event_type)
    )
  `;
});
