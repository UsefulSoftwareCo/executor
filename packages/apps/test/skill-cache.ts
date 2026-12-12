import { DatabaseSync } from "node:sqlite";
import { sqliteCache } from "@executor-js/app-cache/sqlite";
import { authorCache } from "../src/implementation/cache.ts";
import { Context, Effect } from "effect";

export const skillCache = Effect.gen(function* () {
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
  return () =>
    authorCache(
      {
        transport: (command) => execute("test", command).pipe(Effect.map(({ reply }) => reply)),
        background: () => Effect.die(new Error("Unexpected background cache refresh")),
      },
      { app: {} },
      new AbortController().signal,
      Context.empty(),
    );
});
