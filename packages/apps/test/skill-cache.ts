import { DatabaseSync } from "node:sqlite";
import type { CacheTransport } from "@executor-js/app-cache/contracts";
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
  const transport: CacheTransport = (command) =>
    execute("test", command).pipe(Effect.map(({ reply }) => reply));
  const cache = (intercept?: (send: CacheTransport) => CacheTransport) =>
    authorCache(
      {
        transport: intercept === undefined ? transport : intercept(transport),
        background: () => Effect.die(new Error("Unexpected background cache refresh")),
      },
      { app: {} },
      new AbortController().signal,
      Context.empty(),
    );
  return Object.assign(cache, {
    usage: () => {
      const row = db.prepare("SELECT bytes, count FROM executor_cache_usage").get();
      return { bytes: Number(row?.["bytes"]), count: Number(row?.["count"]) };
    },
  });
});
