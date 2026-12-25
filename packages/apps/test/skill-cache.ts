import type { CacheTransport } from "@executor-js/app-cache/contracts";
import { nodeSqliteCache } from "../../app-cache/testing/node-sqlite.ts";
import { authorCache } from "../src/implementation/cache.ts";
import { Context, Effect } from "effect";

export const skillCache = Effect.gen(function* () {
  const { execute, get } = yield* nodeSqliteCache;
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
      const row = get("SELECT bytes, count FROM executor_cache_usage");
      return { bytes: Number(row?.["bytes"]), count: Number(row?.["count"]) };
    },
  });
});
