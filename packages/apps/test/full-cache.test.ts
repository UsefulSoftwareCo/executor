import { expect } from "@effect/vitest";
import { cacheLimits } from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Clock, Context, Effect, Schema } from "effect";
import { nodeSqliteCache } from "../../app-cache/testing/node-sqlite.ts";
import { authorCache } from "../src/implementation/cache.ts";
import { catalogCache } from "../src/implementation/catalog-cache.ts";
import declarations from "./full-cache.verifies.ts";

const minute = 60_000;
const wallTime = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue());
const blockBytes = 1_000_000;
const evictions = 3;

const openCache = Effect.gen(function* () {
  const store = yield* nodeSqliteCache;
  const cache = authorCache(
    {
      transport: (command) => store.execute("test", command).pipe(Effect.map(({ reply }) => reply)),
      background: () => Effect.die(new Error("Unexpected background cache refresh")),
    },
    { app: {} },
    new AbortController().signal,
    Context.empty(),
  );
  return { cache, minutesPass: (minutes: number) => store.moveStoredTimesBack(minutes * minute) };
});

const tools = Array.from({ length: 65 }, (_, index) => ({
  name: `tool-${index}`,
  text: `${index} `.padEnd(60_000, "a"),
}));
const servedStale = { freshFor: "2 days" } as const;
const neverStale = { freshFor: "7 days", staleFor: 0 } as const;
const reads = [
  ["list", servedStale],
  ["summaries", servedStale],
  ["resolve", servedStale],
  ["list", neverStale],
  ["resolve", neverStale],
] as const;
const answers = {
  list: tools,
  summaries: tools.map(({ text }) => ({ text: text.slice(0, 10_000) })),
  resolve: tools[40],
};

tests(declarations, {
  "evicted-catalogs-load-again": property(
    { refreshedAfter: Schema.Int.check(Schema.isBetween({ minimum: 6, maximum: 58 })) },
    ({ refreshedAfter }) =>
      Effect.gen(function* () {
        for (const [method, keep] of reads) {
          const { cache, minutesPass } = yield* openCache;
          let loads = 0;
          const catalog = (revalidate: boolean) =>
            catalogCache({
              cache,
              prefix: ["catalog"],
              revalidate,
              ...keep,
              schema: Schema.Struct({ name: Schema.String, text: Schema.String }),
              summary: {
                schema: Schema.Struct({ text: Schema.String }),
                of: ({ text }) => ({ text: text.slice(0, 10_000) }),
              },
              load: () =>
                Effect.sync(() => {
                  loads++;
                  return { tools };
                }),
            });
          const read = Effect.gen(function* () {
            const kept = yield* catalog(false);
            return yield* method === "resolve" ? kept.resolve("tool-40") : kept[method]();
          }).pipe(Effect.catch((error) => Effect.succeed({ failed: String(error) })));
          expect(yield* read).toEqual(answers[method]);
          minutesPass(refreshedAfter);
          yield* catalog(true);
          expect(loads).toBe(2);
          minutesPass(1);
          const blocks = Math.ceil((cacheLimits.totalBytes / blockBytes) * (1 + 0.05 * evictions));
          yield* Effect.forEach(Array.from({ length: blocks }).keys(), (block) =>
            Effect.gen(function* () {
              yield* Effect.promise(() =>
                cache.write([{ key: block, value: "a".repeat(blockBytes) }], "2 days"),
              );
              minutesPass(0.1);
              if (block > blocks * 0.7) expect(yield* read).toEqual(answers[method]);
            }),
          );
          expect(loads).toBeGreaterThan(2);
        }
      }).pipe(Effect.scoped, wallTime),
    { runs: 1 },
  ),
});
