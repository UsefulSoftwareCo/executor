import { expect } from "@effect/vitest";
import { CacheError } from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { catalogCache } from "../src/implementation/catalog-cache.ts";
import { wellKnownSkills } from "../src/skills.ts";
import declarations from "./catalog-revisions.verifies.ts";
import { skillCache } from "./skill-cache.ts";

type Store = Effect.Success<typeof skillCache>;
type Cache = ReturnType<Store>;

const skills = (cache: Cache, version: number) => {
  const index = JSON.stringify({
    skills: [{ name: "demo", version: String(version), files: ["SKILL.md"] }],
  });
  const document = `---\nname: demo\ndescription: Revision ${version}\n---\n\nRead this.\n`;
  let requests = 0;
  const fetch = (async (input) => {
    requests++;
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    return new Response(pathname === "/index.json" ? index : document);
  }) satisfies typeof globalThis.fetch;
  return Effect.promise(() =>
    wellKnownSkills({ url: "https://skills.invalid/index.json", cache, fetch, freshFor: 0 }).then(
      (tools) => ({ description: tools[0]?.description, requests }),
      (error: unknown) => ({ error, requests }),
    ),
  );
};

const tools = (version: number) =>
  Array.from({ length: 65 }, (_, i) => ({ name: `tool-${i}`, version }));

const catalog = (cache: Cache, scope: string, version?: number) =>
  catalogCache({
    cache,
    prefix: ["revisions", scope],
    chunked: scope === "chunks",
    revalidate: version !== undefined,
    schema: Schema.Struct({ name: Schema.String, version: Schema.Int }),
    summary: { schema: Schema.Struct({ version: Schema.Int }), of: ({ version }) => ({ version }) },
    load: () =>
      version === undefined
        ? Effect.die(new Error("Expected a fresh catalog"))
        : Effect.succeed({ tools: tools(version) }),
  });

const wallTime = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue());

const inputs = { start: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 60 })) };

tests(declarations, {
  bounded: property(
    inputs,
    ({ start }) =>
      Effect.gen(function* () {
        const chunks = yield* skillCache;
        const pages = yield* skillCache;
        const versions = Array.from({ length: 12 }, (_, i) => start + i);
        let firstBytes = 0;
        for (const version of versions) {
          expect(yield* skills(chunks(), version)).toEqual({
            description: `Revision ${version}`,
            requests: 3,
          });
          yield* catalog(pages(), "bounded", version);
          const copies = version === start ? 1 : 2;
          const entriesPerRevision = tools(version).length + 2 + 1;
          if (version === start) firstBytes = chunks.usage().bytes;
          expect(chunks.usage().bytes).toBeLessThan(firstBytes * 2.5);
          const entriesPerSkillCatalog = ["index", "demo"].length;
          expect(chunks.usage().count).toBe(1 + copies * entriesPerSkillCatalog);
          expect(pages.usage().count).toBe(1 + copies * entriesPerRevision);
          expect(yield* skills(chunks(), version)).toEqual({
            description: `Revision ${version}`,
            requests: 1,
          });
        }
      }).pipe(wallTime),
    { runs: 1, seed: 2680 },
  ),
  failure: property(
    inputs,
    ({ start }) =>
      Effect.gen(function* () {
        const cache = yield* skillCache;
        yield* skills(cache(), start);
        yield* skills(cache(), start + 1);
        for (const failure of ["write", "publish"]) {
          const broken = cache(
            (send) => (command) =>
              command.operation === failure
                ? Effect.fail(new CacheError({ reason: "storage" }))
                : send(command),
          );
          expect(yield* skills(broken, start + 2)).toHaveProperty("error");
          expect(yield* skills(cache(), start + 1)).toEqual({
            description: `Revision ${start + 1}`,
            requests: 1,
          });
        }
        const pages = yield* skillCache;
        yield* catalog(pages(), "partial", start);
        const initial = pages.usage();
        let writes = 0;
        const partial = pages((send) => (command) => {
          if (command.operation === "write" && ++writes === 2)
            return Effect.fail(new CacheError({ reason: "storage" }));
          return send(command);
        });
        expect(yield* Effect.result(catalog(partial, "partial", start + 1))).toMatchObject({
          _tag: "Failure",
        });
        expect(writes).toBe(2);
        expect(pages.usage()).toEqual(initial);
        const reader = yield* catalog(pages(), "partial");
        expect(yield* reader.list()).toEqual(tools(start));

        for (const scope of ["pages", "chunks"]) {
          const store = yield* skillCache;
          yield* catalog(store(), scope, start);
          const baseline = store.usage();
          for (const failure of ["storage", "rejected", "storage", "unchanged"]) {
            const broken = store((send) => (command) => {
              if (command.operation !== "publish") return send(command);
              return failure === "rejected"
                ? Effect.succeed(false)
                : Effect.fail(new CacheError({ reason: "storage" }));
            });
            const version = failure === "unchanged" ? start : start + 1;
            expect(yield* Effect.result(catalog(broken, scope, version))).toMatchObject({
              _tag: "Failure",
            });
            expect(store.usage()).toEqual(baseline);
            const retained = yield* catalog(store(), scope);
            expect(yield* retained.list()).toEqual(tools(start));
          }
          yield* catalog(store(), scope, start + 1);
          expect(store.usage().count).toBe(1 + 2 * (baseline.count - 1));
          const latest = yield* catalog(store(), scope);
          expect(yield* latest.list()).toEqual(tools(start + 1));
        }
      }).pipe(wallTime),
    { runs: 1, seed: 2680 },
  ),
  reader: property(
    inputs,
    ({ start }) =>
      Effect.gen(function* () {
        for (const method of ["list", "summaries", "resolve", "chunks"] as const) {
          const cache = yield* skillCache;
          yield* catalog(cache(), method, start);
          let overtaken = false;
          const slow = cache(
            (send) => (command) =>
              send(command).pipe(
                Effect.tap(() =>
                  Effect.gen(function* () {
                    if (command.operation !== "acquire" || overtaken) return;
                    overtaken = true;
                    yield* catalog(cache(), method, start + 1);
                    yield* catalog(cache(), method, start + 2);
                  }).pipe(Effect.orDie),
                ),
              ),
          );
          const reader = yield* catalog(slow, method);
          const latest = tools(start + 2);
          const read = <A>(effect: Effect.Effect<A, unknown>) =>
            effect.pipe(Effect.catch((error) => Effect.succeed({ error })));
          switch (method) {
            case "chunks":
            case "list":
              expect(yield* read(reader.list())).toEqual(latest);
              break;
            case "summaries":
              expect(yield* read(reader.summaries())).toEqual(
                latest.map(({ version }) => ({ version })),
              );
              break;
            case "resolve":
              expect(yield* read(reader.resolve("tool-0"))).toEqual(latest[0]);
              break;
          }
        }
      }).pipe(wallTime),
    { runs: 1, seed: 2680 },
  ),
  rollback: property(
    inputs,
    ({ start }) =>
      Effect.gen(function* () {
        for (const overtaken of [false, true]) {
          const store = yield* skillCache;
          let committedUsage: ReturnType<typeof store.usage> | undefined;
          const lostReply = store((send) => (command) => {
            if (command.operation !== "publish") return send(command);
            return Effect.gen(function* () {
              yield* send(command);
              if (overtaken) yield* catalog(store(), "lost", start + 1).pipe(Effect.orDie);
              committedUsage = store.usage();
              return yield* new CacheError({ reason: "timeout" });
            });
          });
          expect(yield* Effect.result(catalog(lostReply, "lost", start))).toMatchObject({
            _tag: "Failure",
          });
          expect(store.usage()).toEqual(committedUsage);
          const committed = yield* catalog(store(), "lost");
          expect(yield* committed.list()).toEqual(tools(overtaken ? start + 1 : start));
        }

        const cache = yield* skillCache;
        const delayed: Effect.Effect<unknown, CacheError>[] = [];
        const overlap = cache((send) => (command) => {
          if (command.operation !== "invalidate") return send(command);
          delayed.push(send(command));
          return Effect.fail(new CacheError({ reason: "timeout" }));
        });
        yield* skills(cache(), start);
        yield* skills(cache(), start + 1);
        expect(yield* skills(overlap, start + 2)).toEqual({
          description: `Revision ${start + 2}`,
          requests: 3,
        });
        expect(delayed.length).toBeGreaterThan(0);
        yield* skills(cache(), start);
        yield* Effect.all(delayed);
        expect(yield* skills(cache(), start)).toEqual({
          description: `Revision ${start}`,
          requests: 1,
        });
      }).pipe(wallTime),
    { runs: 1, seed: 2680 },
  ),
});
