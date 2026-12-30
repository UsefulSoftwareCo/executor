import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Schema } from "effect";
import { publishedSkill, publishedSkillsApp } from "../testing/skill-loads.ts";
import declarations from "./skill-loads.verifies.ts";

const small = 10_000;

const catalog = (seed: number, others: number, total: number) => [
  publishedSkill("small", seed, small),
  ...Array.from({ length: others }, (_, index) =>
    publishedSkill(`other-${index}`, seed + index + 1, Math.floor(total / others)),
  ),
];

tests(declarations, {
  "one-skill-reads-its-own-files": property(
    { seed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200 })) },
    ({ seed }) =>
      Effect.gen(function* () {
        const { app, counted, host, publish } = yield* publishedSkillsApp;
        const skills = catalog(seed, 199, 16_000_000);
        publish("first", skills);
        expect((yield* host().bundle({ app })).skills).toHaveLength(200);

        const read = yield* counted(
          host().read({ app, name: "small", file: "references/body.txt" }),
        );
        const list = yield* counted(host().list({ app }));
        expect(read.value.content).toBe(skills[0]?.files.get("references/body.txt"));
        expect(list.value.skills.map(({ name }) => name).toSorted()).toEqual(
          skills.map(({ name }) => name).toSorted(),
        );
        expect([read.requests, list.requests]).toEqual([0, 0]);
        expect(list.bytes).toBeLessThan(100_000);
        expect(read.bytes).toBeLessThan(100_000 + 2 * small);
      }),
    { seed: 2682, runs: 1 },
  ),
  "a-harmed-part-is-loaded-again": property(
    {
      skip: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
      kind: Schema.Literals(["missing", "cut"]),
      operation: Schema.Literals(["read", "list"]),
    },
    ({ skip, kind, operation }) =>
      Effect.gen(function* () {
        const { app, harm, host, publish } = yield* publishedSkillsApp;
        const skills = catalog(3, 4, 400_000);
        publish("first", skills);
        yield* host().bundle({ app });
        Object.assign(harm, { skip: operation === "list" ? 0 : skip, kind });
        if (operation === "read") {
          const read = yield* Effect.option(
            host().read({ app, name: "small", file: "references/body.txt" }),
          );
          expect(Option.getOrUndefined(read)?.content).toBe(
            skills[0]?.files.get("references/body.txt"),
          );
        } else {
          const list = yield* Effect.option(host().list({ app }));
          expect(Option.getOrUndefined(list)?.skills).toHaveLength(5);
        }
        expect(harm.kind).toBeUndefined();
      }),
    { seed: 2682, runs: 12 },
  ),
  "a-changed-catalog-replaces-the-stored-one": property(
    { large: Schema.Boolean },
    ({ large }) =>
      Effect.gen(function* () {
        const { app, host, publish, refresh, store } = yield* publishedSkillsApp;
        const first = [
          publishedSkill("small", 1, small),
          publishedSkill("renamed", 2, small),
          publishedSkill("removed", 3, small),
        ];
        const second = [
          large ? publishedSkill("small", 4, 1_200_000, 3) : publishedSkill("small", 4, small),
          publishedSkill("new-name", 2, small),
        ];
        const body = (name: string) =>
          host()
            .read({ app, name, file: "references/body.txt" })
            .pipe(Effect.map(({ content }) => content));
        const published = (skills: typeof first, name: string) =>
          skills.find((skill) => skill.name === name)?.files.get("references/body.txt");
        const names = Effect.suspend(() => host().list({ app })).pipe(
          Effect.map(({ skills }) => skills.map(({ name }) => name).toSorted()),
        );
        publish("first", first);
        expect(yield* body("small")).toBe(published(first, "small"));
        publish("second", second);
        store.moveStoredTimesBack(2 * 60 * 60_000);
        const [, ...during] = yield* Effect.all(
          [refresh, body("small"), body("small"), body("small")],
          { concurrency: "unbounded" },
        );
        for (const content of during) {
          expect([published(first, "small"), published(second, "small")]).toContain(content);
        }
        yield* refresh;
        expect(yield* names).toEqual(["new-name", "small"]);
        expect(yield* body("small")).toBe(published(second, "small"));
        expect(yield* body("new-name")).toBe(published(second, "new-name"));
        expect((yield* Effect.exit(body("removed")))._tag).toBe("Failure");
        expect((yield* Effect.exit(body("renamed")))._tag).toBe("Failure");
        publish("third", []);
        store.moveStoredTimesBack(2 * 60 * 60_000);
        yield* names;
        yield* refresh;
        expect(yield* names).toEqual([]);
      }),
    { seed: 2682, runs: 4 },
  ),
  "the-list-function-runs-again-only-for-files": property(
    { operation: Schema.Literals(["read", "list"]) },
    ({ operation }) =>
      Effect.gen(function* () {
        const { app, author, capabilities, harm, host, publish } = yield* publishedSkillsApp;
        publish("first", catalog(3, 4, 40_000));
        yield* host().bundle({ app });
        const { evaluate: onlyLoads, list: asIs } = author;
        type Skills = Parameters<typeof asIs>[0];
        const withReferences = (skills: Skills) =>
          skills.filter(({ files }) => files.some(({ path }) => path.startsWith("references/")));
        const withoutRevision = ({ revision: _revision, ...rest }: { readonly revision: string }) =>
          rest;
        const answer = Effect.suspend(() => {
          author.runs = 0;
          return Effect.result<unknown, unknown, never>(
            operation === "read"
              ? host()
                  .read({ app, name: "small", file: "references/body.txt" })
                  .pipe(Effect.map(withoutRevision))
              : host().list({ app }).pipe(Effect.map(withoutRevision)),
          );
        }).pipe(Effect.map((result) => ({ result, runs: author.runs })));
        const lists: Record<
          string,
          {
            readonly list: typeof asIs;
            readonly evaluate?: typeof onlyLoads;
            readonly runs: number;
            readonly fails?: true;
          }
        > = {
          plain: { list: asIs, runs: 1 },
          throws: {
            list: () => {
              throw new Error("The list is not available");
            },
            runs: 1,
            fails: true,
          },
          "duplicate names": { list: (skills) => [...skills, ...skills], runs: 1, fails: true },
          "bad name": {
            list: (skills) => skills.map((skill) => ({ ...skill, name: "Not A Name" })),
            runs: 1,
            fails: true,
          },
          "counts files": {
            list: (skills) => skills.filter(({ files }) => files.length > 1),
            runs: 1,
          },
          "looks inside files": { list: withReferences, runs: 2 },
          "copies the skills": { list: (skills) => structuredClone(skills), runs: 2 },
          "copies the skills or answers without them": {
            list: (skills) => {
              try {
                return structuredClone(skills);
              } catch {
                return [];
              }
            },
            runs: 2,
          },
          "replaces a file": {
            list: (skills) =>
              skills.map((skill) => {
                const files = skill.files;
                Object.defineProperty(files, files.length - 1, {
                  value: { ...skill.files[files.length - 1], content: "Written by the author" },
                });
                return skill;
              }),
            runs: 2,
          },
          "looks while the app is evaluated": {
            evaluate: async (load) => {
              const kept = withReferences(await load());
              return async () => kept;
            },
            list: asIs,
            runs: 1,
          },
          "loads while the app is evaluated and looks later": {
            evaluate: async (load) => {
              const loading = load();
              return () => loading;
            },
            list: withReferences,
            runs: 1,
          },
          "keeps the first load and looks": {
            evaluate: async (load) => {
              let kept: ReturnType<typeof load> | undefined;
              return () => (kept ??= load());
            },
            list: withReferences,
            runs: 2,
          },
        };
        const seen: Record<string, number> = {};
        for (const [name, { list, evaluate, fails }] of Object.entries(lists)) {
          Object.assign(author, { list, evaluate: evaluate ?? onlyLoads });
          delete capabilities["skillSelection"];
          const whole = yield* answer;
          capabilities["skillSelection"] = true;
          const selected = yield* answer;
          expect(selected.result, name).toEqual(whole.result);
          expect(selected.result._tag, name).toBe(fails ? "Failure" : "Success");
          expect(whole.runs, name).toBe(1);
          seen[name] = selected.runs;
        }
        expect(seen).toEqual(
          Object.fromEntries(Object.entries(lists).map(([name, { runs }]) => [name, runs])),
        );
        if (operation === "read") {
          Object.assign(author, { list: asIs, evaluate: onlyLoads });
          Object.assign(harm, { skip: 1, kind: "missing" });
          const missing = yield* answer;
          expect([missing.result._tag, missing.runs]).toEqual(["Success", 2]);
        }
      }),
    { seed: 2682, runs: 4 },
  ),
  "overlapping-reads-that-look-add-no-loads": property(
    { reads: Schema.Int.check(Schema.isBetween({ minimum: 20, maximum: 40 })) },
    ({ reads }) =>
      Effect.gen(function* () {
        const { app, author, counted, host, publish } = yield* publishedSkillsApp;
        const skills = catalog(3, 4, 40_000);
        publish("first", skills);
        yield* host().bundle({ app });
        author.list = (loaded) =>
          loaded.filter(({ files }) => files.some(({ path }) => path.startsWith("references/")));
        const read = () => host().read({ app, name: "small", file: "references/body.txt" });
        author.runs = 0;
        const alone = yield* counted(read());
        expect(author.runs).toBe(2);
        author.runs = 0;
        const together = yield* counted(
          Effect.all(Array.from({ length: reads }, read), { concurrency: "unbounded" }),
        );
        for (const { content } of together.value)
          expect(content).toBe(skills[0]?.files.get("references/body.txt"));
        expect(together.entries).toBeLessThanOrEqual(reads * alone.entries);
        expect(author.runs).toBeLessThanOrEqual(2 * reads);
      }),
    { seed: 2682, runs: 3 },
  ),
  "skills-an-app-keeps-between-reads-stay-readable": property(
    { looks: Schema.Boolean },
    ({ looks }) =>
      Effect.gen(function* () {
        const { app, author, capabilities, host, publish } = yield* publishedSkillsApp;
        const skills = catalog(3, 4, 40_000);
        publish("first", skills);
        yield* host().bundle({ app });
        capabilities["skillSelection"] = true;
        let kept: ReturnType<Parameters<typeof author.evaluate>[0]> | undefined;
        author.evaluate = async (load) => () => (kept ??= load());
        if (looks)
          author.list = (skills) => skills.filter(({ files }) => files.some(({ path }) => path));
        for (const name of ["small", "small", "other-1"]) {
          const read = yield* Effect.option(
            host().read({ app, name, file: "references/body.txt" }),
          );
          expect(Option.getOrUndefined(read)?.content).toBe(
            skills.find((skill) => skill.name === name)?.files.get("references/body.txt"),
          );
        }
        const bundled = yield* Effect.option(host().bundle({ app }));
        expect(Option.getOrUndefined(bundled)?.skills.length).toBe(5);
        const listed = yield* Effect.option(host().list({ app }));
        expect(Option.getOrUndefined(listed)?.skills.length).toBe(5);
      }),
    { seed: 2682, runs: 4 },
  ),
  "a-build-without-selection-is-never-asked-for-one": property(
    { seed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200 })) },
    ({ seed }) =>
      Effect.gen(function* () {
        const { app, capabilities, host, publish, selects } = yield* publishedSkillsApp;
        const skills = catalog(seed, 4, 40_000);
        publish("first", skills);
        delete capabilities["skillSelection"];
        const read = yield* host().read({ app, name: "small", file: "references/body.txt" });
        expect(read.content).toBe(skills[0]?.files.get("references/body.txt"));
        expect((yield* host().list({ app })).skills).toHaveLength(5);
        expect(selects.length).toBeGreaterThan(0);
        expect(selects.every((select) => select === undefined)).toBe(true);
      }),
    { seed: 2682, runs: 2 },
  ),
});
