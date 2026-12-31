import { expect } from "@effect/vitest";
import { cacheLimits } from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { nodeSqliteCache } from "../testing/node-sqlite.ts";
import declarations from "./full-cache.verifies.ts";

type Cache = Effect.Success<typeof nodeSqliteCache>;

const day = 24 * 60 * 60_000;
const mostAtOnce = 0.07;
const wallTime = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue());
const key = (index: number) => index.toString(16).padStart(64, "0");
const Usage = Schema.Struct({ bytes: Schema.Number, count: Schema.Number });
const usage = (cache: Cache) =>
  Schema.decodeUnknownSync(Usage)(cache.get("SELECT bytes, count FROM executor_cache_usage"));
const stored = (cache: Cache) =>
  cache
    .all("SELECT key FROM executor_cache WHERE value IS NOT NULL ORDER BY key")
    .map((row) => Number.parseInt(String(row["key"]), 16));

const write = (cache: Cache, indices: ReadonlyArray<number>, size: number, app = "test") =>
  Effect.gen(function* () {
    const until = (yield* Clock.currentTimeMillis) + day;
    return yield* cache.execute(app, {
      operation: "write",
      entries: indices.map((index) => ({
        key: key(index),
        entry: { value: "a".repeat(size), version: "1", freshUntil: until, staleUntil: until },
      })),
    });
  });
const secondsPass = (cache: Cache, seconds: number) =>
  Effect.sync(() => cache.moveStoredTimesBack(seconds * 1_000));
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => from + index);

const others = `
  CREATE TABLE app_rows (id TEXT PRIMARY KEY, body TEXT);
  CREATE TABLE credentials (id TEXT PRIMARY KEY, body TEXT);
  CREATE TABLE approvals (id TEXT PRIMARY KEY, body TEXT);
  CREATE TABLE sessions (id TEXT PRIMARY KEY, body TEXT);
  INSERT INTO app_rows VALUES ('1', 'row'), ('2', 'row');
  INSERT INTO credentials VALUES ('1', 'secret');
  INSERT INTO approvals VALUES ('1', 'pending');
  INSERT INTO sessions VALUES ('1', 'open');
`;
const everythingElse = (cache: Cache) =>
  cache
    .all(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('executor_cache', 'executor_cache_usage') ORDER BY name",
    )
    .map(({ name }) => ({ name, rows: cache.all(`SELECT * FROM "${String(name)}"`) }));

tests(declarations, {
  "oldest-entries-go-first": property(
    {
      size: Schema.Int.check(Schema.isBetween({ minimum: 900_000, maximum: 1_900_000 })),
      rewritten: Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 9 })),
      perWrite: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
    },
    ({ size, rewritten, perWrite }) =>
      Effect.gen(function* () {
        const cache = yield* nodeSqliteCache;
        const room = Math.floor(cacheLimits.totalBytes / (size + 2));
        for (const index of range(0, room)) {
          yield* write(cache, [index], size);
          yield* secondsPass(cache, 60);
        }
        yield* write(cache, [rewritten], size);
        yield* secondsPass(cache, 60);
        const load = (index: number) =>
          cache.execute("test", { operation: "acquire", key: key(index), refresh: true });
        yield* load(1);
        const { reply } = yield* load(0);
        const { lease } = Schema.decodeUnknownSync(Schema.Struct({ lease: Schema.String }))(reply);

        const before = stored(cache);
        const added = range(room, room + perWrite);
        const { replaced } = yield* write(cache, added, size);
        const after = stored(cache);
        const gone = before.filter((index) => !after.includes(index));
        expect(replaced).toBe(true);
        expect(after).toEqual(expect.arrayContaining(added));
        const byAge = [...before.filter((index) => index !== rewritten), rewritten];
        expect(gone).toEqual(byAge.slice(0, gone.length).sort((a, b) => a - b));
        expect(gone.length).toBeGreaterThan(0);
        expect(usage(cache).bytes).toBeLessThanOrEqual(cacheLimits.totalBytes);
        expect(gone.length * size).toBeLessThan(
          cacheLimits.totalBytes * mostAtOnce + perWrite * size,
        );

        const until = (yield* Clock.currentTimeMillis) + day;
        const published = yield* cache.execute("test", {
          operation: "publish",
          key: key(0),
          lease,
          entry: { value: "loaded", version: "2", freshUntil: until, staleUntil: until },
        });
        expect(published.reply).toBe(true);
        expect(stored(cache)).toContain(0);
        yield* secondsPass(cache, 60);
        yield* write(cache, [room + perWrite], 1);
        expect(cache.all("SELECT key FROM executor_cache WHERE value IS NULL")).toEqual([]);
      }).pipe(Effect.scoped, wallTime),
    { runs: 4 },
  ),
  "many-small-entries": property(
    {},
    () =>
      Effect.gen(function* () {
        const cache = yield* nodeSqliteCache;
        const batch = cacheLimits.batchEntries;
        const writes = Math.ceil(cacheLimits.totalEntries / batch) + 3;
        yield* Effect.forEach(range(0, writes), (index) =>
          Effect.gen(function* () {
            yield* write(cache, range(index * batch, (index + 1) * batch), 1);
            expect(usage(cache).count).toBeLessThanOrEqual(cacheLimits.totalEntries);
          }),
        );
        expect(usage(cache).count).toBeGreaterThan(cacheLimits.totalEntries * (1 - mostAtOnce));
      }).pipe(Effect.scoped, wallTime),
    { runs: 1 },
  ),
  "only-cache-entries-go": property(
    {},
    () =>
      Effect.gen(function* () {
        const cache = yield* nodeSqliteCache;
        const neighbor = yield* nodeSqliteCache;
        for (const store of [cache, neighbor]) store.run(others);
        yield* write(neighbor, [0, 1, 2], 1_000_000);
        const before = { here: everythingElse(cache), there: everythingElse(neighbor) };
        const kept = neighbor.all("SELECT * FROM executor_cache");
        const size = 1_900_000;
        const writes = Math.ceil((2 * cacheLimits.totalBytes) / size);
        for (const index of range(0, writes)) {
          yield* write(cache, [index], size);
          yield* secondsPass(cache, 1);
        }
        expect(stored(cache).length).toBeLessThan(writes);
        expect({ here: everythingElse(cache), there: everythingElse(neighbor) }).toEqual(before);
        expect(neighbor.all("SELECT * FROM executor_cache")).toEqual(kept);
      }).pipe(Effect.scoped, wallTime),
    { runs: 1 },
  ),
});
