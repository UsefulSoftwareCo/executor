import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  allToolsCatalog,
  pageLimits,
  type AppShape,
  type Timing,
} from "../testing/all-tools-list.ts";
import declarations from "./all-tools-list.verifies.ts";

const slugs = [
  "mail",
  "mail-box",
  "mail-box-x1",
  "a",
  "a-b",
  "notes",
  "calendar",
  "drive",
  "issues",
  "wiki",
  "chat",
  "deploys",
  ...Array.from({ length: 18 }, (_, index) => `app-${index}`),
];
const slugAt = (index: number) => slugs[index % slugs.length] ?? "app";
const Int = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const readsAtOnce = 2;
const appsAhead = 7;
const forever = 1_000_000;

const App = Schema.Struct({
  tools: Int(0, 40),
  hundreds: Schema.Literals([0, 0, 1, 4, 13]),
  appOnlyEvery: Schema.Literals([0, 0, 0, 2, 5]),
  schemaChars: Schema.Literals([60, 60, 60, 60, 60, 60, 60, 60, 4_000, 90_000]),
  opens: Schema.Literals(["yes", "yes", "yes", "yes", "unlinked", "refuses"]),
  failsAt: Schema.Literals([-1, -1, -1, -1, 0, 80, 150, 730, 1_170]),
  emptyAt: Schema.Literals([-1, -1, -1, -1, -1, -1, -1, -1, 0, 200]),
  slowAt: Schema.Literals([-1, -1, 0, 100]),
});
const plain: typeof App.Type = {
  tools: 0,
  hundreds: 1,
  appOnlyEvery: 0,
  schemaChars: 60,
  opens: "yes",
  failsAt: -1,
  emptyAt: -1,
  slowAt: -1,
};
const shapesOf = (apps: ReadonlyArray<typeof App.Type>) =>
  apps.map(
    (
      { tools, hundreds, appOnlyEvery, schemaChars, opens, failsAt, emptyAt, slowAt },
      index,
    ): AppShape => ({
      slug: slugAt(index),
      tools: hundreds * 100 + tools,
      schemaChars,
      linked: opens !== "unlinked",
      refuses: opens === "refuses",
      ...(appOnlyEvery === 0 ? {} : { appOnlyEvery }),
      ...(failsAt < 0 ? {} : { failsAt }),
      ...(emptyAt < 0 ? {} : { emptyAt }),
      ...(slowAt < 0 ? {} : { slowAt }),
    }),
  );
const Apps = Schema.Array(App).check(Schema.isBetweenLength(1, 12));
const From = Schema.NullOr(Schema.Struct({ app: Int(0, 23), offset: Int(0, 250) }));
const positionOf = (from: typeof From.Type) =>
  from === null ? undefined : { app: slugAt(from.app), offset: from.offset };

const fullPage = { slug: "a", tools: 2_600 };
const slowApps = (apps: number, slow: Partial<AppShape>) =>
  Array.from({ length: apps }, (_, index): AppShape => ({ slug: `b-${index}`, tools: 1, ...slow }));

tests(declarations, {
  "slow-shared-read-hides-no-app": property(
    {
      today: Int(1, 20),
      unlinked: Int(0, 3),
      newFormat: Int(0, 3),
      sharedReadMs: Schema.Literals([0, 3_900, 4_100, 60_000]),
    },
    ({ today, unlinked, newFormat, sharedReadMs }) =>
      Effect.gen(function* () {
        const shapes = Array.from({ length: newFormat + unlinked + today }, (_, index) => ({
          slug: `app-${String(index).padStart(2, "0")}`,
          tools: 1,
          newFormat: index < newFormat,
          linked: index < newFormat || index >= newFormat + unlinked,
        }));
        const { list } = allToolsCatalog(shapes, { sharedReadMs });
        const page = yield* list();
        expect(page.shown.map(([app]) => app)).toEqual(
          shapes.filter(({ linked }) => linked).map(({ slug }) => slug),
        );
        expect(page.millis).toBeLessThan(pageLimits.waitMs * 2);
      }),
    {
      runs: 20,
      regressions: {
        "the first app has no account": {
          today: 19,
          unlinked: 1,
          newFormat: 0,
          sharedReadMs: 60_000,
        },
        "the first app is of the new format": {
          today: 4,
          unlinked: 0,
          newFormat: 1,
          sharedReadMs: 60_000,
        },
      },
    },
  ),
  "cold-apps-open-in-turn": property(
    { evaluateMs: Schema.Array(Int(0, 9_000)).check(Schema.isBetweenLength(1, 12)) },
    ({ evaluateMs }) =>
      Effect.gen(function* () {
        const shapes = evaluateMs.map((millis, index) => ({
          slug: slugAt(index),
          tools: 1,
          evaluateMs: millis,
        }));
        const reference = yield* allToolsCatalog(shapes).oneByOne();
        const { list, seen, hidden } = allToolsCatalog(shapes);
        expect(hidden(yield* list(), reference)).toEqual([]);
        expect(seen.opening.peak).toBe(1);
      }),
    {
      runs: 30,
      regressions: { "eight at once": { evaluateMs: Array.from({ length: 8 }, () => 2_200) } },
    },
  ),
  "slow-reads-hide-nothing": property(
    {
      apps: Schema.Array(
        Schema.Struct({
          tools: Schema.Literals([0, 1, 60, 250, 900]),
          ends: Schema.Literals([true, true, true, true, true, false]),
        }),
      ).check(Schema.isBetweenLength(1, 8)),
      connections: Int(1, 4),
      pageReadMs: Schema.Literals([50, 700, 1_100, 1_900, 3_900]),
    },
    ({ apps, connections, pageReadMs }) =>
      Effect.gen(function* () {
        const shapes = apps.map(({ tools, ends }, index) => ({
          slug: slugAt(index),
          tools,
          pageReadMs: ends ? pageReadMs : forever,
        }));
        const timing: Timing = { connections };
        const reference = yield* allToolsCatalog(shapes, timing).oneByOne();
        const { list, hidden } = allToolsCatalog(shapes, timing);
        const page = yield* list();
        expect(hidden(page, reference)).toEqual([]);
        expect(page.millis).toBeLessThanOrEqual(
          reference.millis + pageLimits.waitMs + readsAtOnce * pageReadMs,
        );
      }),
    {
      runs: 40,
      regressions: {
        "every read waits for one connection": {
          connections: 1,
          pageReadMs: 1_900,
          apps: Array.from({ length: 5 }, () => ({ tools: 900 as const, ends: true })),
        },
        "the reads of one app never end": {
          connections: 4,
          pageReadMs: 50,
          apps: [
            { tools: 250, ends: false },
            { tools: 60, ends: true },
            { tools: 250, ends: true },
          ],
        },
      },
    },
  ),
  "full-page-waits-for-no-other-app": property(
    {
      apps: Int(1, 9),
      slow: Schema.Literals(["cold", "to open", "to read"]),
      cut: Schema.Literals(["by tools", "by size"]),
    },
    ({ apps, slow, cut }) =>
      Effect.gen(function* () {
        const shapes = [
          { ...fullPage, schemaChars: cut === "by size" ? 9_000 : 60 },
          ...slowApps(
            apps,
            slow === "to read"
              ? { pageReadMs: forever }
              : { evaluateMs: slow === "cold" ? 200 : forever },
          ),
        ];
        const timing: Timing = { pageReadMs: 50 };
        const reference = yield* allToolsCatalog(shapes, timing).oneByOne();
        const { list, seen } = allToolsCatalog(shapes, timing);
        const page = yield* list();
        expect({ shown: page.shown, next: page.next }).toEqual({
          shown: reference.shown,
          next: reference.next,
        });
        expect(page.millis).toBeLessThanOrEqual(reference.millis);
        expect(seen.batches.length).toBeLessThanOrEqual(slow === "to read" ? apps + 1 : 3);
        expect(page.stillRunning).toBe(0);
      }),
    { runs: 12 },
  ),
  "pages-as-read-one-by-one": property(
    { apps: Apps, from: From },
    ({ apps, from }, { reached }) =>
      Effect.gen(function* () {
        const shapes = shapesOf(apps);
        const { list, resolve } = allToolsCatalog(shapes);
        const { oneByOne } = allToolsCatalog(shapes);
        const names: Array<string> = [];
        const follow = (position: ReturnType<typeof positionOf>): Effect.Effect<void> =>
          Effect.gen(function* () {
            const page = yield* list(position);
            const { shown, next } = yield* oneByOne(position);
            expect({ shown: page.shown, next: page.next }).toEqual({ shown, next });
            names.push(...page.names);
            if (
              !apps.some(
                ({ failsAt, emptyAt, opens }) =>
                  failsAt >= 0 || emptyAt >= 0 || opens === "refuses",
              )
            )
              for (const [index, [app, tool]] of shown.entries())
                if (shown[index - 1]?.[0] !== app)
                  expect(yield* Effect.orDie(resolve(page.names[index] ?? ""))).toEqual([
                    app,
                    tool,
                  ]);
            if (next === undefined) return;
            reached(shown.length === pageLimits.tools ? "cut by tools" : "cut by size");
            if (apps.some(({ failsAt }) => failsAt >= 0)) reached("cut with a failed read");
            yield* follow(next);
          });
        yield* follow(positionOf(from));
        expect(new Set(names).size).toBe(names.length);
      }),
    {
      runs: 100,
      mustReach: ["cut by tools", "cut by size", "cut with a failed read"],
      regressions: {
        "a page that ends with its app": {
          from: null,
          apps: Array.from({ length: 26 }, () => plain),
        },
        "a page that ends before an app with no account": {
          from: null,
          apps: [
            { ...plain, hundreds: 13 },
            ...Array.from({ length: 3 }, () => ({ ...plain, hundreds: 4 as const })),
            { ...plain, hundreds: 0 },
            { ...plain, opens: "unlinked" },
          ],
        },
        "only app-only tools after the cut": {
          from: null,
          apps: [
            { ...plain, hundreds: 13, tools: 0 },
            { ...plain, hundreds: 13, tools: 0, appOnlyEvery: 2 },
            { ...plain, hundreds: 4, tools: 1, appOnlyEvery: 5 },
          ],
        },
        "a failed read among the rest": {
          from: null,
          apps: [{ ...plain, hundreds: 13, failsAt: 730 }, plain, { ...plain, hundreds: 13 }],
        },
        "an app whose tools go while it is read": {
          from: null,
          apps: [{ ...plain, hundreds: 13, emptyAt: 200, slowAt: 100 }, plain],
        },
        "a tool that fails just past the cut": {
          from: null,
          apps: [
            { ...plain, hundreds: 13, tools: 40 },
            { ...plain, hundreds: 13, failsAt: 1_170 },
          ],
        },
        "a tool that fails just past the cut of a list that reads one by one": {
          from: null,
          apps: [
            { ...plain, failsAt: 0 },
            { ...plain, hundreds: 13, tools: 40 },
            { ...plain, hundreds: 13, failsAt: 1_170 },
          ],
        },
        "a short app that is still being read near the cut": {
          from: null,
          apps: [
            plain,
            { ...plain, hundreds: 0, tools: 40, slowAt: 0 },
            { ...plain, failsAt: 80 },
            { ...plain, hundreds: 13, tools: 40 },
            { ...plain, hundreds: 4 },
            { ...plain, hundreds: 4 },
            { ...plain, hundreds: 4 },
            plain,
          ],
        },
        "an app that refuses to open": {
          from: null,
          apps: [plain, { ...plain, opens: "refuses" }, plain],
        },
      },
    },
  ),
  "reads-shared-and-bounded": property(
    { apps: Apps, from: From },
    ({ apps, from }) =>
      Effect.gen(function* () {
        const shapes = shapesOf(
          apps.map((app) => ({
            ...app,
            appOnlyEvery: 0 as const,
            failsAt: -1 as const,
            emptyAt: -1 as const,
            slowAt: -1 as const,
          })),
        );
        const timing: Timing = { pageReadMs: 50 };
        const { apps: listed, list, seen } = allToolsCatalog(shapes, timing);
        const alone = allToolsCatalog(shapes, timing);
        const position = positionOf(from);
        yield* list(position);
        yield* alone.oneByOne(position);
        const reachable = listed.filter(
          ({ slug }) => position === undefined || slug >= position.app,
        );
        for (const batch of seen.batches) {
          expect(batch).toBe(seen.batches[0]);
          expect(batch).toEqual(reachable.map(({ id }) => id));
        }
        expect(seen.batches.length).toBeLessThanOrEqual(alone.seen.batches.length + appsAhead);
        expect(seen.reading.peak).toBeLessThanOrEqual(readsAtOnce);
        const keys = seen.reads.map(([app, offset]) => String([app, offset]));
        expect(new Set(keys).size).toBe(keys.length);
        const needed = new Set(alone.seen.reads.map(String));
        const extra = seen.reads.filter((read) => !needed.has(String(read)));
        expect(extra.length).toBeLessThan(readsAtOnce);
        const limits = new Map(
          alone.seen.reads.map(([app, offset, limit]) => [String([app, offset]), limit]),
        );
        for (const [app, offset, limit] of seen.reads)
          if (offset > 0) expect(limits.get(String([app, offset])) ?? limit).toBe(limit);
      }),
    {
      runs: 60,
      regressions: {
        "cut by tools in the first app": {
          from: null,
          apps: Array.from({ length: 12 }, () => ({ ...plain, hundreds: 13 as const })),
        },
        "cut within a hundred tools": {
          from: null,
          apps: Array.from({ length: 3 }, () => ({ ...plain, hundreds: 13 as const, tools: 40 })),
        },
        "an app that refuses to open": {
          from: null,
          apps: [plain, { ...plain, opens: "refuses" }, plain, plain],
        },
        "cut by size in the first app": {
          from: null,
          apps: Array.from({ length: 8 }, () => ({
            ...plain,
            hundreds: 13 as const,
            schemaChars: 90_000 as const,
          })),
        },
      },
    },
  ),
  "large-schemas-read-in-turn": property(
    {
      apps: Schema.Array(Schema.Literals([20, 100, 300])).check(Schema.isBetweenLength(1, 12)),
      schemaChars: Schema.Literals([60, 8_000, 40_000, 90_000]),
    },
    ({ apps, schemaChars }) =>
      Effect.gen(function* () {
        const shapes = apps.map((tools, index) => ({ slug: slugAt(index), tools, schemaChars }));
        const timing: Timing = { pageReadMs: 50 };
        const { list, seen } = allToolsCatalog(shapes, timing);
        yield* list();
        const largestRead = Math.min(pageLimits.read, Math.max(...apps)) * schemaChars;
        expect(seen.chars).toBeLessThanOrEqual(pageLimits.chars + largestRead);
        const small =
          apps.reduce((sum, tools) => sum + tools, 0) * schemaChars < pageLimits.chars / 2;
        if (small && seen.reads.length > 2) expect(seen.reading.peak).toBeGreaterThan(1);
      }),
    {
      runs: 30,
      regressions: {
        "four apps with a hundred large tools": { apps: [100, 100, 100, 100], schemaChars: 90_000 },
      },
    },
  ),
  "failing-apps-are-loaded-live": property(
    {
      apps: Schema.Array(Schema.Literals(["opens", "refuses"])).check(Schema.isBetweenLength(1, 6)),
      named: Schema.Boolean,
    },
    ({ apps, named }) =>
      Effect.gen(function* () {
        const shapes = apps.map((opens, index) => ({
          slug: slugAt(index),
          tools: 3,
          refuses: opens === "refuses",
        }));
        const { list, resolve, seen } = allToolsCatalog(shapes);
        if (named) yield* resolve(`${slugAt(0)}_x1`);
        else yield* list();
        expect(seen.waitBounds).toEqual(new Set([undefined]));
      }),
    { runs: 10, regressions: { "a failing app": { apps: ["refuses", "opens"], named: false } } },
  ),
});
