import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  appId,
  appListDatabase,
  appListHost,
  outcome,
  shownBy,
  versionId,
  type AppShape,
} from "../testing/mcp-app-list.ts";
import declarations from "./mcp-app-list.verifies.ts";

const Slot = Schema.Literals(["none", "one", "many"]);
const Version = Schema.Struct({ mine: Slot, team: Slot, swapped: Schema.Boolean });
const Links = Schema.Literals([0, 1, 1, 2]);
const App = Schema.Struct({
  versions: Schema.Tuple([Version, Version]),
  format: Schema.Literals(["today", "today", "today", "new", "undeployed"]),
  audience: Schema.Literals(["everyone", "everyone", "everyone", "private"]),
  own: Links,
  shared: Links,
});
const Apps = Schema.Array(App).check(Schema.isBetweenLength(1, 6));
const Grant = Schema.Literals(["everything", "even apps", "one account"]);

const needing: typeof App.Type = {
  versions: [
    { mine: "one", team: "none", swapped: false },
    { mine: "none", team: "many", swapped: true },
  ],
  format: "today",
  audience: "everyone",
  own: 1,
  shared: 1,
};
const ToolModes = Schema.Literals(["legacy", "optimized", "per-app", "all-tools"]);
const namingApps = ["optimized", "per-app", "all-tools"] as const;
const listMethods = ["tools/list", "prompts/list", "resources/list", "resources/templates/list"];
const newFormat: typeof App.Type = { ...needing, format: "new" };
const neverDeployed: typeof App.Type = { ...needing, format: "undeployed" };
const listCases = {
  "no new-format app": { apps: [needing], grant: "everything", toolMode: "legacy" },
  "none, and tools named by app": {
    apps: [needing, neverDeployed],
    grant: "everything",
    toolMode: "optimized",
  },
  "one new-format app": { apps: [needing, newFormat], grant: "everything", toolMode: "legacy" },
  "one, and tools named by app": {
    apps: [needing, newFormat, neverDeployed],
    grant: "everything",
    toolMode: "optimized",
  },
  "one the caller may not use": {
    apps: [needing, { ...newFormat, audience: "private" }],
    grant: "everything",
    toolMode: "optimized",
  },
} as const;
const eachWay = (
  apps: ReadonlyArray<AppShape>,
  grant: typeof Grant.Type,
  toolMode: typeof ToolModes.Type,
) =>
  Effect.gen(function* () {
    const host = yield* appListHost(apps);
    const byOwner = yield* host.mcp(grant, toolMode);
    const byApp = yield* host.mcp(grant, toolMode, false);
    return yield* Effect.forEach(listMethods, (method) =>
      Effect.gen(function* () {
        const now = yield* host.recorded(byOwner.send(method));
        const before = yield* host.recorded(byApp.send(method));
        return { method, now, before };
      }),
    );
  }).pipe(Effect.provide(appListDatabase));
const appsAskedAbout = (statements: ReadonlyArray<string>) =>
  statements
    .filter((statement) => statement.includes("apps_host_per_member"))
    .map((statement) => /a\.app in \(([^)]*)\)/u.exec(statement)?.[1]?.split(",").length);
const askingWhichAreNew = (statement: string) => statement.includes("a.app, a.deployment");
const requiring = (statement: string) => statement.includes("requirements");
const listing = (statement: string) =>
  statement.includes('"executor_apps"."owner" = ') &&
  statement.includes('ORDER BY "executor_apps"."id"');
const byAppHost = (statement: string) =>
  statement.includes('FROM "executor_apps"') && !statement.includes('"executor_apps"."owner" = ');

interface Listed {
  readonly tools: ReadonlyArray<{ readonly name: string }>;
}
const besidesPages = ({ tools }: Listed) => tools.filter(({ name }) => !name.includes("."));

tests(declarations, {
  "lists-read-no-requirements": property(
    { apps: Apps, grant: Grant },
    ({ apps, grant }) =>
      Effect.gen(function* () {
        const shapes = [
          needing,
          { ...needing, format: "undeployed" as const },
          { ...needing, format: "new" as const },
          ...apps,
        ];
        const host = yield* appListHost(shapes);
        const mcp = yield* host.mcp(grant);
        for (const method of ["tools/list", "prompts/list", "resources/list"]) {
          const listed = yield* host.recorded(mcp.send(method));
          expect(listed.value, method).toBeDefined();
          expect(listed.statements.filter(listing), method).toHaveLength(1);
          expect(
            listed.statements.filter((statement) => requiring(statement) && !byAppHost(statement)),
            method,
          ).toEqual([]);
        }
        const backend = yield* host.request(grant);
        expect(yield* backend.listApps()).toEqual(
          shapes.flatMap((app, index) =>
            app.audience === "private" || (grant === "even apps" && index % 2 === 1)
              ? []
              : [
                  {
                    id: appId(index),
                    name: `notes ${index}`,
                    slug: `notes-${index}`,
                    activeVersion:
                      app.format === "undeployed"
                        ? null
                        : versionId(index, app.format === "new" ? "new" : 0),
                  },
                ],
          ),
        );
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 3 },
  ),
  "accounts-as-one-app-at-a-time": property(
    { apps: Apps, grant: Grant },
    ({ apps, grant }) =>
      Effect.gen(function* () {
        const host = yield* appListHost(apps);
        const together = yield* host.request(grant);
        const shown = (yield* together.listApps()).map((app) => app.id);
        for (const app of shown)
          expect(yield* outcome(together.listAccounts({ app })), app).toEqual({
            answered: yield* host.accountsAlone(grant, app),
          });
        const listed = shown;
        const alone = yield* host.request(grant);
        const answers = yield* Effect.forEach(
          listed,
          (app) => outcome(together.searchableTools({ app }, { searchBatch: listed })),
          { concurrency: "unbounded" },
        );
        for (const [index, app] of listed.entries())
          expect(answers[index], app).toEqual(yield* outcome(alone.searchableTools({ app }, {})));
      }).pipe(Effect.provide(appListDatabase)),
    {
      runs: 5,
      regressions: {
        "every kind of requirement": {
          grant: "everything",
          apps: (["one", "many"] as const).flatMap((slot) =>
            [false, true].flatMap((swapped) =>
              ([0, 1, 2] as const).map((links) => ({
                ...needing,
                versions: [
                  { mine: slot, team: slot, swapped },
                  { mine: "none", team: "none", swapped },
                ] as const,
                own: links,
                shared: links,
                audience: "everyone" as const,
                format: "today" as const,
              })),
            ),
          ),
        },
        "new-format apps among the others": {
          grant: "everything",
          apps: [needing, newFormat, { ...needing, own: 2 }, newFormat],
        },
        "a grant for one account": {
          grant: "one account",
          apps: (["one", "many"] as const).map((slot) => ({
            ...needing,
            versions: [
              { mine: slot, team: "one", swapped: false },
              { mine: "none", team: "none", swapped: false },
            ] as const,
            own: 2,
            shared: 1,
            audience: "everyone" as const,
            format: "today" as const,
          })),
        },
      },
    },
  ),
  "all-tools-lists-follow-access": property(
    {
      apps: Apps,
      grant: Schema.Literals(["everything", "even apps"]),
      lost: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
    },
    ({ apps, grant, lost }) =>
      Effect.gen(function* () {
        const shapes = [
          needing,
          { ...needing, audience: "private" as const },
          newFormat,
          { ...newFormat, audience: "private" as const },
          ...apps.map((app) => ({ ...app, own: 2, shared: 2 })),
        ];
        const usable = [...shapes.keys()].filter((index) => {
          const shape = shapes[index];
          return (
            shape?.audience === "everyone" &&
            shape.format !== "undeployed" &&
            (grant === "everything" || index % 2 === 0)
          );
        });
        const host = yield* appListHost(shapes);
        const mcp = yield* host.mcp(grant, "all-tools");
        expect(shownBy(yield* mcp.send("tools/list")).toSorted()).toEqual(usable.toSorted());
        const gone = usable[lost % usable.length] ?? 0;
        yield* host.makePrivate(gone);
        expect(shownBy(yield* mcp.send("tools/list")).toSorted()).toEqual(
          usable.filter((index) => index !== gone).toSorted(),
        );
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 3 },
  ),
  "each-version-has-its-own-requirements": property(
    { apps: Apps },
    ({ apps }) =>
      Effect.gen(function* () {
        const shapes = [needing, ...apps.map((app) => ({ ...app, format: "today" as const }))];
        const visible = shapes.flatMap((app, index) =>
          app.audience === "private" ? [] : [appId(index)],
        );
        const host = yield* appListHost(shapes);
        const { reads, waitTogether } = yield* host.sharedReads;
        const first = yield* host.request("everything", reads);
        const second = yield* host.request("everything", reads);
        for (const request of [first, second])
          expect((yield* request.listApps()).map((app) => app.id)).toEqual(visible);
        const before = yield* Effect.forEach(visible, (app) =>
          host.accountsAlone("everything", app),
        );
        for (const index of shapes.keys()) yield* host.activate(index, 1);
        const after = yield* host.request("everything");
        const now = yield* Effect.forEach(visible, (app) =>
          outcome(after.searchableTools({ app }, {})),
        );
        const answers = yield* waitTogether(
          [first, second].map((request) =>
            host.recorded(
              Effect.gen(function* () {
                const accounts = yield* Effect.forEach(
                  visible,
                  (app) => request.listAccounts({ app }),
                  { concurrency: "unbounded" },
                );
                const searched = yield* Effect.forEach(
                  visible,
                  (app) => outcome(request.searchableTools({ app }, { searchBatch: visible })),
                  { concurrency: "unbounded" },
                );
                return { accounts, searched };
              }),
            ),
          ),
        );
        expect(answers.map(({ value }) => value)).toEqual([
          { accounts: before, searched: now },
          { accounts: before, searched: now },
        ]);
        expect(
          answers.map(({ statements }) => statements.filter(listing).length),
          "the second request takes the first's later list",
        ).toEqual([1, 0]);
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 4 },
  ),
  "a-lost-version-fails-only-its-app": property(
    { apps: Apps, lost: Schema.Literals(["removed", "unreadable"]) },
    ({ apps, lost }) =>
      Effect.gen(function* () {
        const shapes = [needing, ...apps.map((app) => ({ ...app, format: "today" as const }))];
        const visible = shapes.flatMap((app, index) =>
          app.audience === "private" ? [] : [appId(index)],
        );
        const host = yield* appListHost(shapes);
        const other = yield* host.request("everything");
        const kept = visible.slice(1);
        const expected = yield* Effect.forEach(kept, (app) =>
          Effect.zip(
            outcome(other.listAccounts({ app })),
            outcome(other.searchableTools({ app }, {})),
          ),
        );
        yield* host.loseVersion(0, 0, lost);
        const request = yield* host.request("everything");
        expect((yield* request.listApps()).map((app) => app.id)).toEqual(visible);
        const failing = { app: appId(0) };
        for (const answer of [
          yield* outcome(request.listAccounts(failing)),
          yield* outcome(request.searchableTools(failing, { searchBatch: visible })),
        ])
          expect(answer).toMatchObject({ refused: { _tag: "StorageError" } });
        expect(
          yield* Effect.forEach(kept, (app) =>
            Effect.zip(
              outcome(request.listAccounts({ app })),
              outcome(request.searchableTools({ app }, { searchBatch: visible })),
            ),
          ),
        ).toEqual(expected);
      }).pipe(Effect.provide(appListDatabase)),
    {
      runs: 3,
      regressions: {
        "a removed version": { apps: [], lost: "removed" },
        "requirements that cannot be read": { apps: [], lost: "unreadable" },
      },
    },
  ),
  "a-search-reads-requirements-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* appListHost(Array.from({ length: 30 }, () => needing));
        const mcp = yield* host.mcp("everything");
        const search = yield* host.recorded(
          mcp.send("tools/call", { name: "search", arguments: { query: "notes" } }),
        );
        expect(search.value).toMatchObject({ isError: false });
        const reads = search.statements.filter(
          (statement) => requiring(statement) && !statement.includes("executor_apps"),
        );
        expect(reads).toHaveLength(1);
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 1 },
  ),
  "the-owner-read-replaces-one": property(
    { apps: Apps, grant: Grant, toolMode: ToolModes },
    ({ apps, grant, toolMode }) =>
      Effect.gen(function* () {
        for (const { method, now, before } of yield* eachWay(apps, grant, toolMode)) {
          const readsNoApps =
            !apps.some((app) => app.format === "new") &&
            (method !== "tools/list" || toolMode === "legacy");
          const others = before.statements.filter((statement) => !askingWhichAreNew(statement));
          expect(now.statements.filter(askingWhichAreNew), method).toHaveLength(1);
          expect(now.statements, method).toHaveLength(readsNoApps ? 1 : 1 + others.length);
        }
      }),
    { runs: 3, regressions: listCases },
  ),
  "only-new-format-apps-are-looked-up": property(
    { apps: Apps, grant: Grant, toolMode: ToolModes },
    ({ apps, grant, toolMode }) =>
      Effect.gen(function* () {
        const host = yield* appListHost(apps);
        const mcp = yield* host.mcp(grant, toolMode);
        const usable = apps.filter(
          (app, index) =>
            app.format === "new" &&
            app.audience === "everyone" &&
            (grant !== "even apps" || index % 2 === 0),
        ).length;
        const listed = yield* host.recorded(mcp.send("tools/list"));
        expect(appsAskedAbout(listed.statements)).toEqual(Array(usable).fill(1));
        const searched = yield* host.recorded(
          mcp.send("tools/call", { name: "search", arguments: { query: "notes" } }),
        );
        expect(searched.value).toMatchObject({ isError: false });
        expect(appsAskedAbout(searched.statements)).toEqual(usable === 0 ? [] : [usable]);
      }).pipe(Effect.provide(appListDatabase)),
    {
      runs: 3,
      regressions: {
        ...listCases,
        "several new-format apps": {
          apps: [newFormat, needing, newFormat, neverDeployed, newFormat],
          grant: "even apps",
          toolMode: "optimized",
        },
      },
    },
  ),
  "every-tool-mode-lists-the-same": property(
    { apps: Apps, grant: Grant, toolMode: ToolModes },
    ({ apps, grant, toolMode }) =>
      Effect.gen(function* () {
        for (const { method, now, before } of yield* eachWay(apps, grant, toolMode)) {
          expect(before.value, method).toBeDefined();
          expect(now.value, method).toEqual(before.value);
        }
      }),
    { runs: 3, regressions: listCases },
  ),
  "lists-naming-apps-read-both-at-once": property(
    { apps: Apps, grant: Grant },
    ({ apps, grant }) =>
      Effect.gen(function* () {
        const host = yield* appListHost(apps);
        for (const toolMode of namingApps) {
          const mcp = yield* host.mcp(grant, toolMode);
          const { statements, during } = yield* host.recorded(mcp.send("tools/list"));
          expect(statements.filter(listing), toolMode).toHaveLength(1);
          expect(
            during[statements.findIndex(listing)]?.filter(askingWhichAreNew),
            toolMode,
          ).toHaveLength(1);
        }
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 3 },
  ),
  "a-default-list-reads-no-apps": property(
    { apps: Apps, grant: Grant },
    ({ apps, grant }) =>
      Effect.gen(function* () {
        const host = yield* appListHost(
          apps.map((app) => (app.format === "new" ? { ...app, format: "undeployed" } : app)),
        );
        const mcp = yield* host.mcp(grant);
        const { statements } = yield* host.recorded(mcp.send("tools/list"));
        expect(statements.filter(askingWhichAreNew)).toHaveLength(1);
        expect(statements).toHaveLength(1);
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 3 },
  ),
  "only-one-list-alone-starts-both": property(
    { apps: Apps, grant: Grant },
    ({ apps, grant }) =>
      Effect.gen(function* () {
        const host = yield* appListHost(apps);
        for (const toolMode of namingApps) {
          const mcp = yield* host.mcp(grant, toolMode);
          for (const [name, request] of Object.entries({
            "a batch": mcp.batch(["tools/list"]),
            "a call": mcp.send("tools/call", { name: "notes-0.unknown", arguments: {} }),
            "a page read": mcp.send("resources/read", { uri: "ui://notes-0/unknown" }),
          })) {
            const { statements, during } = yield* host.recorded(request);
            expect(statements.filter(askingWhichAreNew), `${name}, ${toolMode}`).toHaveLength(1);
            expect(
              statements.filter(
                (statement, at) => listing(statement) && during[at]?.some(askingWhichAreNew),
              ),
              `${name}, ${toolMode}`,
            ).toEqual([]);
          }
        }
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 2 },
  ),
  "a-late-or-failed-owner-read-changes-no-list": property(
    { apps: Apps, grant: Grant },
    ({ apps, grant }) =>
      Effect.gen(function* () {
        const host = yield* appListHost([newFormat, needing, ...apps]);
        for (const toolMode of namingApps) {
          const mcp = yield* host.mcp(grant, toolMode);
          const list = mcp.send("tools/list");
          const usual = yield* host.recorded(list);
          const late = yield* host.recorded(list, {
            read: "new-format apps",
            how: "waits for the app list",
          });
          const failed = yield* host.recorded(list, { read: "new-format apps", how: "fails" });
          expect(usual.value.tools, toolMode).not.toEqual([]);
          expect(late.value, toolMode).toEqual(usual.value);
          expect(besidesPages(failed.value), toolMode).toEqual(besidesPages(usual.value));
          expect(usual.statements.filter(askingWhichAreNew), toolMode).toHaveLength(1);
          expect(late.statements.filter(askingWhichAreNew), toolMode).toHaveLength(2);
        }
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 2 },
  ),
  "a-failed-app-list-leaves-the-rest": property(
    { apps: Apps, grant: Grant },
    ({ apps, grant }) =>
      Effect.gen(function* () {
        const host = yield* appListHost([newFormat, needing, ...apps]);
        const byDefault = yield* host.mcp(grant);
        const usual: Listed = yield* byDefault.send("tools/list");
        for (const toolMode of namingApps) {
          const mcp = yield* host.mcp(grant, toolMode);
          const failed = yield* host.recorded(mcp.send("tools/list"), {
            read: "app list",
            how: "fails",
          });
          expect(besidesPages(usual), toolMode).not.toEqual([]);
          expect(failed.value?.tools, toolMode).toEqual(besidesPages(usual));
        }
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 2 },
  ),
  "a-closed-connection-stops-the-list": property(
    { grant: Grant, apps: Schema.Literals(["today's", "new-format"]) },
    ({ grant, apps }) =>
      Effect.gen(function* () {
        const host = yield* appListHost(apps === "today's" ? [needing] : [newFormat, needing]);
        for (const toolMode of namingApps) {
          const mcp = yield* host.mcp(grant, toolMode);
          for (const read of ["new-format apps", "app list", "access"] as const)
            expect(yield* mcp.stoppedDuring(read), `${toolMode}, ${read}`).toBe(true);
          const untouched = yield* host.mcp(grant, toolMode);
          expect(yield* mcp.send("tools/list"), toolMode).toEqual(
            yield* untouched.send("tools/list"),
          );
        }
      }).pipe(Effect.provide(appListDatabase)),
    {
      runs: 1,
      regressions: {
        "no new-format app": { grant: "everything", apps: "today's" },
        "a new-format app": { grant: "everything", apps: "new-format" },
      },
    },
  ),
});
