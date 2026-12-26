import { expect } from "@effect/vitest";
import { cacheLimits, type CacheCommand } from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { startRecords } from "../../apps-host/testing/prepare-records.ts";
import { makeCache } from "../src/index.ts";
import { nodeSqliteCache } from "../testing/node-sqlite.ts";
import declarations from "./unchanged-rewrites.verifies.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const wallTime = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue());

const key = (index: number) => index.toString(16).padStart(64, "0");

const entry = (value: string, staleUntil: number, version = "1") => ({
  value,
  version,
  freshUntil: staleUntil,
  staleUntil,
});

const batch = (value: string, staleUntil: number): CacheCommand => ({
  operation: "write",
  entries: Array.from({ length: 64 }, (_, i) => ({ key: key(i), entry: entry(value, staleUntil) })),
});

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const storedEntry = Effect.gen(function* () {
  const cache = yield* nodeSqliteCache;
  return {
    ...cache,
    write: (staleUntil: number, version?: string) =>
      cache.execute("test", {
        operation: "write",
        entries: [{ key: key(0), entry: entry("a", staleUntil, version) }],
      }),
    expiry: () => {
      const row = cache.get("SELECT fresh, stale FROM executor_cache");
      return { fresh: Number(row?.["fresh"]), stale: Number(row?.["stale"]) };
    },
  };
});

const lifetime = day + 5 * minute;

tests(declarations, {
  "unchanged-rewrites-write-nothing": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* Effect.acquireRelease(
          Effect.promise(() => startRecords()),
          (started) => Effect.promise(() => started.stop()),
        );
        const now = yield* Clock.currentTimeMillis;
        const asked = now + day + minute;
        const { value } = yield* Effect.promise(() =>
          workerd.post<{ readonly value: ReadonlyArray<number> }>("/cache", {
            commands: [
              { operation: "read", keys: [] },
              batch("a", asked),
              batch("a", asked),
              batch("a", asked + hour),
              { operation: "invalidate", key: key(7) },
              batch("a", asked + hour),
              batch("b", asked + hour),
              batch("b", now + hour),
              batch("b", now + 2 * hour),
            ],
          }),
        );
        const [, created, repeated, extended, , restored, changed, shortened, short] = value;
        expect({ created, repeated, extended, restored, changed, shortened, short }).toEqual({
          created: 4 * 64,
          repeated: 0,
          extended: 0,
          restored: 4,
          changed: 2 * 64,
          shortened: 2 * 64,
          short: 2 * 64,
        });
      }).pipe(wallTime),
    { runs: 1 },
  ),
  "shorter-retentions-shorten-expiry": property(
    {
      retentions: Schema.Array(between(day + minute, cacheLimits.retentionMs - 2 * hour)).check(
        Schema.isMinLength(2),
        Schema.isMaxLength(6),
      ),
      elapsed: between(0, 2 * hour),
    },
    ({ retentions, elapsed }, { reached }) =>
      Effect.gen(function* () {
        const cache = yield* storedEntry;
        let previous = 0;
        for (const retention of retentions) {
          const asked = (yield* Clock.currentTimeMillis) + retention;
          yield* cache.write(asked);
          const { fresh, stale } = cache.expiry();
          expect(fresh).toBe(stale);
          expect(stale).toBeGreaterThanOrEqual(asked);
          expect(stale).toBeLessThanOrEqual(asked + hour);
          if (stale === previous) reached("a kept entry");
          else if (stale < previous) reached("a shortened expiry");
          else if (previous > 0) reached("an extended expiry");
          cache.moveStoredTimesBack(elapsed);
          previous = stale - elapsed;
        }
      }).pipe(wallTime),
    {
      mustReach: ["a kept entry", "a shortened expiry", "an extended expiry"],
      regressions: {
        "a small step within the headroom": { retentions: [2 * day, 2 * day], elapsed: 5 * minute },
      },
    },
  ),
  "retentions-under-a-day-stay-exact": property(
    { first: between(1, 2 * day), second: between(minute, day - 1) },
    ({ first, second }) =>
      Effect.gen(function* () {
        const cache = yield* storedEntry;
        const now = yield* Clock.currentTimeMillis;
        yield* cache.write(now + first);
        yield* cache.write(now + second);
        expect(cache.expiry()).toEqual({ fresh: now + second, stale: now + second });
        yield* cache.write(now + second - 1);
        expect(cache.expiry()).toEqual({ fresh: now + second - 1, stale: now + second - 1 });
      }).pipe(wallTime),
    {
      regressions: {
        "a millisecond under a day": { first: day - 1, second: day - 1 },
        "after an entry with headroom": { first: day + minute, second: day - 1 },
      },
    },
  ),
  "nothing-outlasts-seven-days": property(
    {
      retention: between(cacheLimits.retentionMs - 2 * hour, 5 * cacheLimits.retentionMs),
      elapsed: between(0, 2 * hour),
    },
    ({ retention, elapsed }, { reached }) =>
      Effect.gen(function* () {
        const cache = yield* storedEntry;
        for (const pause of [elapsed, 0]) {
          const before = yield* Clock.currentTimeMillis;
          yield* cache.write(before + retention);
          const after = yield* Clock.currentTimeMillis;
          const { stale } = cache.expiry();
          expect(stale).toBeGreaterThanOrEqual(
            before + Math.min(retention, cacheLimits.retentionMs),
          );
          expect(stale).toBeLessThanOrEqual(after + cacheLimits.retentionMs);
          reached(retention < cacheLimits.retentionMs ? "headroom cut short" : "a longer request");
          cache.moveStoredTimesBack(pause);
        }
      }).pipe(wallTime),
    {
      mustReach: ["a longer request"],
      regressions: {
        "headroom past the cap": {
          retention: cacheLimits.retentionMs - 30 * minute,
          elapsed: 5 * minute,
        },
      },
    },
  ),
  "leased-entries-are-overwritten": property(
    { lapsed: Schema.Boolean },
    ({ lapsed }) =>
      Effect.gen(function* () {
        const cache = yield* storedEntry;
        const asked = (yield* Clock.currentTimeMillis) + 2 * day;
        yield* cache.write(asked, "1");
        const { lease } = Schema.decodeUnknownSync(Schema.Struct({ lease: Schema.String }))(
          (yield* cache.execute("test", { operation: "acquire", key: key(0), refresh: true }))
            .reply,
        );
        if (lapsed) cache.moveStoredTimesBack(cacheLimits.leaseMs + minute);
        yield* cache.write(asked, "2");
        const published = yield* cache.execute("test", {
          operation: "publish",
          key: key(0),
          lease,
          entry: entry("b", asked),
        });
        expect(published.reply).toBe(false);
        expect(
          (yield* cache.execute("test", { operation: "read", keys: [key(0)] })).reply,
        ).toMatchObject([{ value: "a", version: "2" }]);
      }).pipe(wallTime),
    { regressions: { live: { lapsed: false }, lapsed: { lapsed: true } } },
  ),
  "parts-outlive-their-manifest": property(
    {
      visits: Schema.Array(
        Schema.Struct({
          after: Schema.Literals([
            5 * minute,
            40 * minute,
            2 * hour,
            lifetime - minute,
            lifetime,
            2 * day,
          ]),
          lost: Schema.NullOr(Schema.Literals([0, 1, 2])),
        }),
      ).check(Schema.isMaxLength(12)),
    },
    ({ visits }, { reached }) =>
      Effect.gen(function* () {
        const cache = yield* nodeSqliteCache;
        const app = makeCache(
          (command) => cache.execute("test", command).pipe(Effect.map(({ reply }) => reply)),
          Effect.orDie,
        );
        const parts = [0, 1, 2].map((index) => ({ key: ["part", index], value: `part ${index}` }));
        const visit = app.get({
          key: "manifest",
          schema: Schema.Int,
          freshFor: 5 * minute,
          staleFor: day,
          load: app.write(parts, lifetime + 5 * minute).pipe(Effect.as(parts.length)),
        });
        const manifest = () =>
          Number(cache.get("SELECT stale FROM executor_cache WHERE value = '3'")?.["stale"]);
        const stored = () => {
          const row = cache.get(
            `SELECT count(*) AS count, min(stale) AS stale FROM executor_cache WHERE value LIKE '"part%'`,
          );
          return { count: Number(row?.["count"]), stale: Number(row?.["stale"]) };
        };
        yield* visit;
        for (const { after, lost } of visits) {
          cache.moveStoredTimesBack(after);
          if (lost !== null) yield* app.invalidate(["part", lost]);
          const before = stored();
          yield* visit;
          const refreshed = stored();
          expect(refreshed.count).toBe(parts.length);
          expect(refreshed.stale).toBeGreaterThanOrEqual(manifest());
          if (before.count < parts.length) reached("a restored part");
          else if (before.stale === refreshed.stale) reached("a refresh that kept the parts");
          else reached("a refresh that extended the parts");
          if (after === lifetime) reached("a reader as rare as the lifetime");
        }
        cache.moveStoredTimesBack(manifest() - (yield* Clock.currentTimeMillis));
        expect((yield* app.read(parts.map(({ key }) => key))).map((part) => part?.value)).toEqual(
          parts.map(({ value }) => value),
        );
      }).pipe(wallTime),
    {
      mustReach: [
        "a restored part",
        "a refresh that kept the parts",
        "a refresh that extended the parts",
        "a reader as rare as the lifetime",
      ],
      regressions: {
        "a daily reader": {
          visits: Array.from({ length: 5 }, () => ({ after: lifetime, lost: null })),
        },
      },
    },
  ),
});
