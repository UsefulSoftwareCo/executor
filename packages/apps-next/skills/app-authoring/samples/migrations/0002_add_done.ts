// #region migration-ts
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE items ADD COLUMN done INTEGER NOT NULL DEFAULT 0`;
});
// #endregion migration-ts
