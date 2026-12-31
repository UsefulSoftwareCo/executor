import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { sqliteCache } from "../src/sqlite.ts";

export const nodeSqliteCache = Effect.gen(function* () {
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (db) => Effect.sync(() => db.close()),
  );
  const execute = sqliteCache({
    sql: {
      exec: (query, ...bindings) => {
        const statement = db.prepare(query);
        const rows = statement.all(...bindings);
        return { toArray: () => rows, one: () => rows[0] };
      },
    },
    transactionSync: (work) => {
      db.exec("BEGIN");
      try {
        const value = work();
        db.exec("COMMIT");
        return value;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  });
  return {
    execute,
    get: (query: string) => db.prepare(query).get(),
    all: (query: string) => db.prepare(query).all(),
    run: (script: string) => db.exec(script),
    moveStoredTimesBack: (ms: number) =>
      db
        .prepare(
          "UPDATE executor_cache SET fresh = fresh - ?, stale = stale - ?, lease_until = lease_until - ?, touched = touched - ?",
        )
        .run(ms, ms, ms, ms),
  };
});
