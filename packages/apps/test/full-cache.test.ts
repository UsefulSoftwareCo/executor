import { createHash, randomBytes } from "node:crypto";
import { expect } from "@effect/vitest";
import { cacheLimits } from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { catalogCache } from "../src/implementation/catalog-cache.ts";
import { string } from "../src/implementation/schema.ts";
import { wellKnownSkills } from "../src/skills.ts";
import declarations from "./full-cache.verifies.ts";
import { skillCache } from "./skill-cache.ts";

type Store = Effect.Success<typeof skillCache>;

const wallTime = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue());
const once = { runs: 1, seed: 2229 };

const blockBytes = 1_900_000;
const write = (store: Store, key: number, size: number) =>
  Effect.promise(() => store().write([{ key, value: "x".repeat(size) }], "7 days"));
const read = (store: Store, key: number) => Effect.promise(() => store().read(key, string()));

const range = (count: number) => Array.from({ length: count }, (_, index) => index);
const roomFor = (store: Store) =>
  Math.floor((cacheLimits.totalBytes - store.usage().bytes) / (blockBytes + 2));

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const readUnderPressure = (
  source: (store: Store) => Effect.Effect<{ value: unknown; loads: number }, unknown>,
) =>
  Effect.gen(function* () {
    const store = yield* skillCache;
    const first = yield* source(store);
    expect(first.loads).toBe(1);
    const expected = digest(first.value);
    const room = roomFor(store);
    yield* Effect.forEach(range(room), (key) => write(store, key, blockBytes));
    const steps = yield* Effect.forEach(range(24), (step) =>
      Effect.gen(function* () {
        yield* write(store, room + step, 400_000);
        const next = yield* source(store);
        expect(digest(next.value)).toBe(expected);
        expect(store.usage().bytes).toBeLessThanOrEqual(cacheLimits.totalBytes);
        return next.loads;
      }),
    );
    const loads = Math.max(...steps);
    expect(loads).toBeGreaterThan(1);
    expect(loads).toBeLessThan(5);
  });

tests(declarations, {
  oldest: property(
    { extra: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })) },
    ({ extra }) =>
      Effect.gen(function* () {
        const store = yield* skillCache;
        const count = Math.ceil(cacheLimits.totalBytes / blockBytes) + extra;
        let loads = 0;
        const loadWhileFilling = Effect.promise(() =>
          store().get({
            key: "slow",
            schema: string(),
            freshFor: "1 day",
            load: ({ cache }) => {
              loads++;
              return range(count)
                .reduce(
                  (written, key) =>
                    written.then(() =>
                      cache.write([{ key, value: "x".repeat(blockBytes) }], "7 days"),
                    ),
                  Promise.resolve(),
                )
                .then(() => "loaded");
            },
          }),
        );
        expect(yield* loadWhileFilling).toBe("loaded");
        expect(yield* loadWhileFilling).toBe("loaded");
        expect(loads).toBe(1);
        expect(store.usage().bytes).toBeLessThanOrEqual(cacheLimits.totalBytes);
        const kept = yield* Effect.filter(range(count), (key) =>
          read(store, key).pipe(Effect.map((value) => value !== undefined)),
        );
        expect(kept.length).toBeGreaterThan(count - extra - 3);
        expect(kept).toEqual(range(count).slice(-kept.length));

        const crowded = yield* skillCache;
        const save = (keys: ReadonlyArray<number>) =>
          Effect.promise(() =>
            crowded().write(
              keys.map((key) => ({ key, value: "x".repeat(blockBytes) })),
              "2 days",
            ),
          );
        yield* save([0]);
        const room = roomFor(crowded) + 1;
        yield* Effect.forEach(range(room).slice(1), (key) => save([key]));
        yield* save([0, room]);
        expect(yield* read(crowded, 0)).toBeDefined();
        expect(yield* read(crowded, room)).toBeDefined();
        expect(yield* read(crowded, 1)).toBeUndefined();
      }).pipe(wallTime),
    once,
  ),
  catalog: property(
    { letter: Schema.Int.check(Schema.isBetween({ minimum: 97, maximum: 99 })) },
    ({ letter }) =>
      Effect.gen(function* () {
        const tools = Array.from({ length: 65 }, (_, i) => ({
          name: `tool-${i}`,
          text: i + String.fromCharCode(letter).repeat(20_000),
        }));
        for (const method of ["list", "summaries", "resolve"] as const) {
          let loads = 0;
          yield* readUnderPressure((store) =>
            Effect.gen(function* () {
              const catalog = yield* catalogCache({
                cache: store(),
                prefix: ["catalog"],
                schema: Schema.Struct({ name: Schema.String, text: Schema.String }),
                summary: {
                  schema: Schema.Struct({ text: Schema.String }),
                  of: ({ text }) => ({ text }),
                },
                load: () =>
                  Effect.sync(() => {
                    loads++;
                    return { tools };
                  }),
              });
              const value = yield* method === "resolve"
                ? catalog.resolve("tool-0")
                : catalog[method]();
              return { value, loads };
            }),
          );
        }
      }).pipe(wallTime),
    once,
  ),
  skills: property(
    { version: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })) },
    ({ version }) =>
      Effect.gen(function* () {
        const files = Array.from({ length: 24 }, (_, i) => `reference-${i}.txt`);
        const reference = new Map(
          files.map((file) => [`/demo/${file}`, randomBytes(120_000).toString("base64")]),
        );
        let loads = 0;
        const fetch = (async (input) => {
          const { pathname } = new URL(input instanceof Request ? input.url : input);
          if (pathname === "/index.json")
            return new Response(
              JSON.stringify({
                skills: [{ name: "demo", version: String(version), files: ["SKILL.md", ...files] }],
              }),
            );
          const content = reference.get(pathname);
          if (content !== undefined) return new Response(content);
          loads++;
          return new Response("---\nname: demo\ndescription: Demo\n---\n\nRead this.\n");
        }) satisfies typeof globalThis.fetch;
        const store = yield* skillCache;
        const load = Effect.promise(() =>
          wellKnownSkills({
            url: "https://skills.invalid/index.json",
            cache: store(),
            fetch,
            freshFor: 0,
          }).then(digest, (error: unknown) => ({ error })),
        );
        const expected = yield* load;
        expect(loads).toBe(1);
        const { count } = store.usage();
        const room = roomFor(store);
        yield* Effect.forEach(range(room + 1), (key) => write(store, key, blockBytes));
        const left = store.usage().count - (room + 1);
        expect(left).toBeGreaterThan(0);
        expect(left).toBeLessThan(count);
        for (const reads of [1, 2]) {
          expect(yield* load, `read ${reads}`).toEqual(expected);
          expect(loads).toBe(2);
        }
      }).pipe(wallTime),
    once,
  ),
});
