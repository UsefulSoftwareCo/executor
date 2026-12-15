import { DatabaseSync } from "node:sqlite";
import { CacheError } from "@executor-js/app-cache/contracts";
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
  const usage = () => {
    const row = db.prepare("SELECT bytes, count FROM executor_cache_usage").get() as
      | { bytes: number; count: number }
      | undefined;
    return { bytes: row?.bytes ?? 0, count: row?.count ?? 0 };
  };
  const writes: { left: number | undefined } = { left: undefined };
  const cache = () =>
    authorCache(
      {
        transport: (command) => {
          if (command.operation === "write" && writes.left !== undefined) {
            if (writes.left <= 0) return Effect.fail(new CacheError({ reason: "storage" }));
            writes.left--;
          }
          return execute("test", command).pipe(Effect.map(({ reply }) => reply));
        },
        background: () => Effect.die(new Error("Unexpected background cache refresh")),
      },
      { app: {} },
      new AbortController().signal,
      Context.empty(),
    );
  return Object.assign(cache, {
    usage,
    failWritesAfter: (count: number | undefined) => {
      writes.left = count;
    },
  });
});
