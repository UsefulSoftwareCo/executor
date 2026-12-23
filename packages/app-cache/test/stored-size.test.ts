import { expect } from "@effect/vitest";
import { cacheLimits, type CacheCommand } from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { startRecords } from "../../apps-host/testing/prepare-records.ts";
import { nodeSqliteCache } from "../testing/node-sqlite.ts";
import declarations from "./stored-size.verifies.ts";

type Cache = Effect.Success<typeof nodeSqliteCache>;

const minute = 60_000;
const wallTime = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue());

const key = (index: number) => index.toString(16).padStart(64, "0");

const entry = (value: string, staleUntil: number) => ({
  value,
  version: "1",
  freshUntil: staleUntil,
  staleUntil,
});

const batch = (count: number, value: string, staleUntil: number): CacheCommand => ({
  operation: "write",
  entries: Array.from({ length: count }, (_, i) => ({
    key: key(i),
    entry: entry(value, staleUntil),
  })),
});

const usage = (cache: Cache) => ({
  ...cache.get("SELECT bytes, count FROM executor_cache_usage"),
});

const Write = Schema.Struct({
  key: Schema.Literals([key(0), key(1), key(2)]),
  value: Schema.Literals(["a", "b", "aa", "é"]),
  expired: Schema.Boolean,
});
const Step = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("write"),
    writes: Schema.NonEmptyArray(Write).check(Schema.isMaxLength(3)),
  }),
  Schema.Struct({ operation: Schema.Literal("publish"), write: Write }),
  Schema.Struct({
    operation: Schema.Literals(["acquire", "release", "invalidate"]),
    key: Write.fields.key,
  }),
]);

tests(declarations, {
  "same-size-rewrites-leave-usage-alone": property(
    {
      count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })),
      text: Schema.String.check(Schema.isMaxLength(20)),
    },
    ({ count, text }) =>
      Effect.gen(function* () {
        const cache = yield* nodeSqliteCache;
        const now = yield* Clock.currentTimeMillis;
        const changes = (command: CacheCommand) =>
          Effect.gen(function* () {
            const total = () => Number(cache.get("SELECT total_changes() AS n")?.["n"]);
            const before = total();
            yield* cache.execute("test", command);
            return total() - before;
          });
        yield* changes({ operation: "read", keys: [] });
        expect(yield* changes(batch(count, `a${text}`, now + minute))).toBe(2 * count);
        expect(yield* changes(batch(count, `a${text}`, now + 2 * minute))).toBe(count);
        expect(
          (yield* cache.execute("test", { operation: "read", keys: [key(count - 1)] })).reply,
        ).toEqual([entry(`a${text}`, now + 2 * minute)]);
        expect(yield* changes(batch(count, `b${text}`, now + 2 * minute))).toBe(count);
        expect(yield* changes(batch(count, `bb${text}`, now + 2 * minute))).toBe(2 * count);
      }).pipe(wallTime),
    { runs: 20 },
  ),
  "same-size-rewrites-write-two-rows": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* Effect.acquireRelease(
          Effect.promise(() => startRecords()),
          (started) => Effect.promise(() => started.stop()),
        );
        const now = yield* Clock.currentTimeMillis;
        const { value } = yield* Effect.promise(() =>
          workerd.post<{ readonly value: ReadonlyArray<number> }>("/cache", {
            commands: [
              { operation: "read", keys: [] },
              batch(64, "a", now + minute),
              batch(64, "a", now + 2 * minute),
              batch(64, "b", now + 2 * minute),
              batch(64, "bb", now + 2 * minute),
            ],
          }),
        );
        expect(value.slice(1)).toEqual([4 * 64, 2 * 64, 2 * 64, 3 * 64]);
      }).pipe(wallTime),
    { runs: 1 },
  ),
  "usage-matches-stored-values": property(
    { steps: Schema.Array(Step).check(Schema.isMaxLength(30)) },
    ({ steps }, { reached, trace }) =>
      Effect.gen(function* () {
        const cache = yield* nodeSqliteCache;
        const now = yield* Clock.currentTimeMillis;
        const leases = new Map<string, string>();
        const stored = ({ value, expired }: typeof Write.Type) =>
          entry(value, expired ? 1 : now + minute);
        const commandOf = (step: typeof Step.Type): CacheCommand => {
          switch (step.operation) {
            case "write":
              return {
                operation: "write",
                entries: step.writes.map((write) => ({ key: write.key, entry: stored(write) })),
              };
            case "publish":
              return {
                operation: "publish",
                key: step.write.key,
                lease: leases.get(step.write.key) ?? "none",
                entry: stored(step.write),
              };
            case "acquire":
              return { operation: "acquire", key: step.key, refresh: true };
            case "release":
              return {
                operation: "release",
                key: step.key,
                lease: leases.get(step.key) ?? "none",
              };
            case "invalidate":
              return { operation: "invalidate", key: step.key };
          }
        };
        const rowOf = (key: string) =>
          cache.get(
            `SELECT value, stale, length(CAST(value AS BLOB)) AS size FROM executor_cache WHERE key = '${key}'`,
          );
        yield* cache.execute("test", { operation: "read", keys: [] });
        for (const step of steps) {
          const command = commandOf(step);
          trace(command);
          const { key: changed } =
            step.operation === "write"
              ? step.writes[0]
              : step.operation === "publish"
                ? step.write
                : step;
          const before = rowOf(changed);
          const { reply } = yield* cache.execute("test", command);
          if (command.operation === "acquire") {
            const { lease } = Schema.decodeUnknownSync(
              Schema.Struct({ lease: Schema.NullOr(Schema.String) }),
            )(reply);
            if (lease !== null) leases.set(command.key, lease);
          }
          const after = rowOf(changed);
          if (before !== undefined && after !== undefined && before["value"] !== after["value"]) {
            if (before["value"] === null) reached("a value over a lease-only row");
            else if (before["size"] === after["size"]) reached("a same-size change");
            else reached("a resize");
          }
          if (cache.get("SELECT 1 FROM executor_cache WHERE stale < 2") !== undefined)
            reached("an expired row");
          expect(usage(cache)).toEqual({
            ...cache.get(
              "SELECT coalesce(sum(length(CAST(value AS BLOB))), 0) AS bytes, count(*) AS count FROM executor_cache",
            ),
          });
        }
      }).pipe(wallTime),
    {
      mustReach: [
        "a value over a lease-only row",
        "a same-size change",
        "a resize",
        "an expired row",
      ],
    },
  ),
  "size-limits-refuse-growth": property(
    {},
    () =>
      Effect.gen(function* () {
        const cache = yield* nodeSqliteCache;
        const now = yield* Clock.currentTimeMillis;
        const write = (index: number, value: string) =>
          cache
            .execute("test", {
              operation: "write",
              entries: [{ key: key(index), entry: entry(value, now + minute) }],
            })
            .pipe(
              Effect.match({
                onSuccess: () => "stored",
                onFailure: ({ reason, limit }) => `${reason}: ${limit}`,
              }),
            );
        const largest = "a".repeat(cacheLimits.entryBytes - 2);
        const entries = cacheLimits.totalBytes / cacheLimits.entryBytes;
        yield* Effect.forEach(Array.from({ length: entries }).keys(), (index) =>
          write(index, largest),
        );
        expect(usage(cache)).toEqual({ bytes: cacheLimits.totalBytes, count: entries });

        expect(yield* write(0, largest)).toBe("stored");
        expect(yield* write(0, `b${largest.slice(1)}`)).toBe("stored");
        expect(yield* write(0, `${largest}a`)).toBe("capacity: entryBytes");
        expect(usage(cache)).toEqual({ bytes: cacheLimits.totalBytes, count: entries });

        expect(yield* write(entries, "")).toBe("stored");
        const kept = (index: number) =>
          cache.get(`SELECT 1 FROM executor_cache WHERE key = '${key(index)}'`) !== undefined;
        expect([0, 1, 2, entries].map(kept)).toEqual([true, false, true, true]);
        const bytes = cacheLimits.totalBytes - cacheLimits.entryBytes + 2;
        expect(usage(cache)).toEqual({ bytes, count: entries });

        expect(yield* write(0, largest.slice(2))).toBe("stored");
        expect(usage(cache)).toEqual({ bytes: bytes - 2, count: entries });
      }).pipe(wallTime),
    { runs: 1 },
  ),
});
