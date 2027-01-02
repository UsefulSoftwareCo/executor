import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Array as Arr, Effect, Schema } from "effect";
import { ToolName } from "../src/contracts/shared.ts";
import {
  rankedSearch,
  type IndexedApp,
  type IndexedTool,
  type SearchedApp,
} from "../testing/ranked-search.ts";
import declarations from "./ranked-search.verifies.ts";

const words = ["issue", "create", "mail", "list"] as const;
const Word = Schema.Literals(words);
const Tool = Schema.Struct({
  words: Schema.Array(Word).check(Schema.isMaxLength(4)),
  readOnly: Schema.Boolean,
});
const Target = Schema.Struct({
  app: Schema.Literals(["desk", "post"]),
  account: Schema.Literals(["work", "home"]),
  labels: Schema.Array(Word).check(Schema.isMaxLength(2)),
  scopes: Schema.Literals(["all", "read-only", "first two", "read-only or first", "none"]),
});
const Listings = Schema.Array(Tool).check(Schema.isMaxLength(6));
const Kind = Schema.Struct({ readOnly: Schema.Boolean, kindConfirmed: Schema.Boolean });
type Scopes = SearchedApp["scopes"];

const scopesOf = (kind: (typeof Target.Type)["scopes"], app: IndexedApp): Scopes => {
  const names = app.tools.map((tool) => ToolName.make(tool.name));
  return {
    all: [],
    "read-only": [{ readOnly: true, names: [] }],
    "first two": [{ readOnly: false, names: names.slice(0, 2) }],
    "read-only or first": [{ readOnly: true, names: names.slice(0, 1) }],
    none: [{ readOnly: false, names: [] }],
  }[kind];
};

const permits = (scopes: Scopes, tool: IndexedTool) =>
  scopes.every(
    (scope) => (scope.readOnly && tool.readOnly) || scope.names.some((name) => name === tool.name),
  );

const ranked = (targets: ReadonlyArray<SearchedApp>, query: ReadonlyArray<string>) => {
  const rows = targets.flatMap(({ app, labels, scopes }, target) =>
    app.tools
      .filter((tool) => permits(scopes, tool))
      .map((tool) => ({
        target,
        tool,
        key: JSON.stringify([app.app, tool.name, tool.words]),
        held: [...tool.name.split("_"), ...tool.words, ...labels],
      })),
  );
  const count = (held: ReadonlyArray<string>, word: string) =>
    held.filter((other) => other === word).length;
  const average = rows.reduce((sum, row) => sum + row.held.length, 0) / rows.length;
  const score = (held: ReadonlyArray<string>) =>
    [...new Set(query)].reduce((sum, word) => {
      const holding = rows.filter((row) => count(row.held, word) > 0).length;
      const times = count(held, word);
      return (
        sum +
        (Math.log(1 + (rows.length - holding + 0.5) / (holding + 0.5)) * times * 2.2) /
          (times + 1.2 * (0.25 + (0.75 * held.length) / average))
      );
    }, 0);
  return Object.values(Arr.groupBy(rows, (row) => row.key))
    .map((same) => {
      const ordinals = same.map((row) => row.target);
      return {
        score: Math.max(...same.map((row) => score(row.held))),
        target: same[0].target,
        also: ordinals.slice(1),
        name: same[0].tool.name,
        description: same[0].tool.words.join(" "),
      };
    })
    .filter((tool) => tool.score > 0)
    .toSorted(
      (left, right) =>
        (Math.abs(left.score - right.score) < 1e-9 ? 0 : right.score - left.score) ||
        left.target - right.target ||
        (left.name < right.name ? -1 : 1),
    )
    .map(({ target, also, name, description }) => ({ target, also, name, description }));
};

const maxApps = 5;
const crowded = (owner: string, name: string, tools: number): IndexedApp => ({
  owner,
  app: name,
  listing: `listing_${name}`,
  tools: Array.from({ length: tools }, (_, index) => ({
    name: `op_${index}`,
    words: index % 4 === 0 ? ["issue"] : ["mail"],
    readOnly: false,
  })),
});
const byStatistics = Effect.gen(function* () {
  const older = yield* rankedSearch;
  yield* Effect.forEach(
    Array.from({ length: 150 }, (_, index) => crowded(`small_${index}`, `small_${index}`, 10)),
    older.index,
  );
  yield* older.gatherStatistics;
  return { none: yield* rankedSearch, "older than the tools": older };
});
const amongManyOwners = Effect.gen(function* () {
  const host = yield* rankedSearch;
  const own = Array.from({ length: maxApps }, (_, index) => crowded("own", `own_${index}`, 20));
  const others = Array.from({ length: 40 }, (_, index) =>
    crowded(`other_${index}`, `other_${index}`, 100),
  );
  yield* Effect.forEach([...own, ...others], host.index);
  yield* host.gatherStatistics;
  return { ...host, own };
});

const largeApp = 3_000;
const withAccounts = Effect.gen(function* () {
  const host = yield* rankedSearch;
  const operations = Array.from({ length: largeApp }, (_, index) => ({
    name: `op_${index}`,
    words: [],
    readOnly: false,
    takesAccount: index % 2 === 0,
  }));
  const listing = (account: string, at: number, tools: ReadonlyArray<IndexedTool>) =>
    host.index({ owner: "own", app: "large", listing: `large_${account}`, account, at, tools });
  yield* listing("home", 1, operations);
  yield* listing("nobody", 2, []);
  yield* host.index({
    ...crowded("other", "other", 1),
    tools: [{ name: "op_other", words: [], readOnly: false, takesAccount: true }],
  });
  const changing = (account: string, at: number, takesAccount: boolean) =>
    host.index({
      owner: "own",
      app: "changed",
      listing: `changed_${account}`,
      account,
      at,
      tools: ["gained", "lost"].map((name) => ({
        name,
        words: [],
        readOnly: false,
        takesAccount: name === "gained" ? takesAccount : !takesAccount,
      })),
    });
  yield* changing("later", 2, true);
  yield* changing("earlier", 1, false);
  yield* host.gatherStatistics;
  return host;
});

tests(declarations, {
  "tells-which-operations-take-an-account": property(
    { operation: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: largeApp - 1 })) },
    ({ operation }, { setup: host }) =>
      Effect.gen(function* () {
        const only = (name: string) => [{ readOnly: false, names: [ToolName.make(name)] }];
        const named = only(`op_${operation}`);
        const before = yield* host.rowsRead;
        expect(yield* host.takesAccount("large", named)).toBe(operation % 2 === 0);
        const after = yield* host.rowsRead;
        expect(after.tools - before.tools).toBeLessThanOrEqual(largeApp + 1);
        expect(
          yield* host.takesAccount("large", [...named, { readOnly: false, names: [] }]),
          "a caller who may not use the operation is told nothing",
        ).toBe(false);
        expect(yield* host.takesAccount("changed", only("gained"))).toBe(true);
        expect(yield* host.takesAccount("changed", only("lost"))).toBe(false);
        expect(yield* host.takesAccount("large", only("op_other"))).toBe(false);
        expect(yield* host.takesAccount("absent", named)).toBe(false);
      }),
    { runs: 10, setup: withAccounts, regressions: { "the last operation": { operation: 2_998 } } },
  ),
  "reads-only-its-own-listings": property(
    {
      apps: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxApps })),
      word: Schema.Literals(["issue", "mail", "absent"]),
    },
    ({ apps, word }, { setup: host }) =>
      Effect.gen(function* () {
        const own = host.own.slice(0, apps);
        const before = yield* host.rowsRead;
        const page = yield* host.search(
          own.map((app) => ({ app, labels: [], scopes: [] })),
          { query: word, offset: 0, limit: 10 },
        );
        expect(page.items.length + page.remaining).toBe(
          own.flatMap((app) => app.tools).filter((tool) => tool.words.includes(word)).length,
        );
        const after = yield* host.rowsRead;
        expect(after.wordEntries).toBe(before.wordEntries);
        const tools = own.flatMap((app) => app.tools).length;
        expect(after.tools - before.tools).toBeGreaterThanOrEqual(tools);
        expect(after.tools - before.tools).toBeLessThanOrEqual(2 * tools + page.items.length);
      }),
    {
      runs: 10,
      setup: amongManyOwners,
      regressions: { "every app and a word most owners hold": { apps: maxApps, word: "issue" } },
    },
  ),
  "work-grows-with-its-tools": property(
    {
      apps: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
      tools: Schema.Int.check(Schema.isBetween({ minimum: 800, maximum: 1200 })),
      query: Schema.Array(Schema.Literals([...words, "op", "absent"])).check(
        Schema.isBetweenLength(1, 8),
      ),
      statistics: Schema.Literals(["none", "older than the tools"]),
    },
    ({ apps, tools, query, statistics }, { setup }) =>
      Effect.gen(function* () {
        const host = setup[statistics];
        const run = yield* host.nextRun;
        const own = Array.from({ length: apps }, (_, index) =>
          crowded("own", `own_${run}_${index}`, Math.ceil(tools / apps)),
        );
        yield* Effect.forEach(own, host.index);
        const rows = yield* host.rowsPerStep(
          own.map((app) => ({ app, labels: [], scopes: [] })),
          { query: query.join(" "), offset: 0, limit: 10 },
        );
        const held = own.flatMap((app) =>
          app.tools.flatMap((tool) => [...tool.name.split("_"), ...tool.words]),
        );
        expect(Math.max(...rows)).toBeLessThanOrEqual(held.length * query.length);
      }),
    {
      runs: 8,
      setup: byStatistics,
      regressions: {
        "one large app that the statistics do not know": {
          apps: 1,
          tools: 1000,
          query: ["mail"],
          statistics: "older than the tools",
        },
        "many words over many apps without statistics": {
          apps: 20,
          tools: 1000,
          query: ["issue", "create", "mail", "list", "op", "absent"],
          statistics: "none",
        },
      },
    },
  ),
  "ranks-like-the-plain-formula": property(
    {
      desk: Schema.Struct({ work: Listings, home: Listings }),
      post: Schema.Struct({ work: Listings, home: Listings }),
      targets: Schema.Array(Target).check(Schema.isBetweenLength(1, 5)),
      query: Schema.Array(Schema.Literals([...words, "op", "absent"])).check(
        Schema.isBetweenLength(1, 2),
      ),
      offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })),
      limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
    },
    ({ targets, query, offset, limit, ...apps }, { setup, reached }) =>
      Effect.gen(function* () {
        const run = yield* setup.nextRun;
        const listed = (app: "desk" | "post", account: "work" | "home"): IndexedApp => ({
          owner: `owner_${run}`,
          app: `${app}_${run}`,
          listing: `listing_${run}_${app}_${account}`,
          tools: apps[app][account].map((shape, index) => ({ name: `op_${index}`, ...shape })),
        });
        for (const app of ["desk", "post"] as const)
          for (const account of ["work", "home"] as const) yield* setup.index(listed(app, account));
        const searched = targets.map(({ app, account, labels, scopes }) => {
          const indexed = listed(app, account);
          return { app: indexed, labels, scopes: scopesOf(scopes, indexed) };
        });
        const expected = ranked(searched, query);
        const page = yield* setup.search(searched, { query: query.join(" "), offset, limit });
        expect(
          page.items.map((item) => ({
            target: item.target,
            also: item.also,
            name: item.tool.name,
            description: item.tool.description,
          })),
        ).toEqual(expected.slice(offset, offset + limit));
        expect(page.remaining).toBe(Math.max(0, expected.length - offset - limit));
        if (expected.length > 1) reached("several matches");
      }),
    { runs: 60, setup: rankedSearch, mustReach: ["several matches"] },
  ),
  "follows-a-changed-kind": property(
    { before: Kind, after: Kind },
    ({ before, after }, { setup, reached }) =>
      Effect.gen(function* () {
        const run = yield* setup.nextRun;
        const listed = (at: number, kind: typeof Kind.Type): IndexedApp => ({
          owner: "own",
          app: `kind_${run}`,
          listing: `listing_kind_${run}`,
          at,
          tools: [{ name: "op", words: ["mail"], ...kind }],
        });
        const app = listed(2, after);
        yield* setup.index(listed(1, before));
        yield* setup.index(app);
        const page = yield* setup.search([{ app, labels: [], scopes: [] }], {
          query: "mail",
          offset: 0,
          limit: 1,
        });
        expect(
          page.items.map(({ tool }) => ({
            readOnly: tool.readOnly === true,
            kindConfirmed: tool.kindConfirmed === true,
          })),
        ).toEqual([after]);
        if (before.readOnly === after.readOnly && before.kindConfirmed && !after.kindConfirmed)
          reached("no longer confirmed");
      }),
    {
      runs: 20,
      setup: rankedSearch,
      mustReach: ["no longer confirmed"],
      regressions: {
        "a read that is no longer confirmed": {
          before: { readOnly: true, kindConfirmed: true },
          after: { readOnly: true, kindConfirmed: false },
        },
      },
    },
  ),
});
