import { Effect, FileSystem } from "effect";
import { KeyValueStore } from "effect/persistence";
import { SqlClient } from "effect/sql";

// #region sql
export const countItems = (userId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      n: number;
    }>`SELECT count(*) AS n FROM items WHERE user_id = ${userId}`;
    return rows[0]?.n ?? 0;
  });
// #endregion sql

// #region files
export const saveReport = (name: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory("/reports", { recursive: true });
    yield* fs.writeFileString(`/reports/${name}.txt`, text);
    return yield* fs.readDirectory("/reports");
  });
// #endregion files

// #region kv
export const lastSync = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const previous = yield* store.get("last-sync");
  yield* store.set("last-sync", new Date().toISOString());
  return previous ?? null;
});
// #endregion kv
