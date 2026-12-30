import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { keepsServerView, serverViewUpdates as updates } from "./split-views-cases.ts";
import {
  detailsOf,
  hydrateOrganization,
  hydrateTabs,
  type OrganizationState,
  organizationServerHtml,
  serverHtml,
  tabText,
  tabsServerHtml,
} from "./split-views-page.ts";
import declarations from "./split-views.verifies.ts";

const setup = Effect.promise(serverHtml);

const values = Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 })));

const tabSwitch = (
  { before, back }: { readonly before: ReadonlyArray<number>; readonly back: boolean },
  { setup: html }: { readonly setup: string },
) =>
  Effect.gen(function* () {
    const page = yield* Effect.acquireRelease(
      Effect.sync(() => hydrateTabs(html)),
      (page) => Effect.sync(page.unmount),
    );
    for (const value of before) yield* Effect.promise(() => page.set({ page: value }));
    const last = before.at(-1) ?? 0;
    yield* Effect.promise(() => page.set({ tab: "eager" }));
    const switched = page.shown();
    const returned = back
      ? yield* Effect.promise(() => page.set({ tab: "lazy" })).pipe(Effect.map(page.shown))
      : null;
    page.loadView();
    const loaded = back
      ? yield* Effect.promise(() => page.lazyDrawn(last)).pipe(Effect.map(page.shown))
      : null;
    expect({ switched, returned, loaded, errors: page.errors }).toEqual({
      switched: { lazy: null, eager: tabText("eager", last), loading: false },
      returned: back ? { lazy: null, eager: null, loading: true } : null,
      loaded: back ? { lazy: tabText("lazy", last), eager: null, loading: false } : null,
      errors: [],
    });
  });

const appPage: OrganizationState = { organization: "a", route: "app", version: 0 };
const appsPage: OrganizationState = { organization: "a", route: "apps", version: 0 };

const organizationSetup = Effect.promise(async () => ({
  app: await organizationServerHtml(appPage),
  apps: await organizationServerHtml(appsPage),
}));

type OrganizationHtml = { readonly app: string; readonly apps: string };

const waitingViews = Schema.Literals(["server view", "browser view"]);

const openWaitingView = (
  waiting: typeof waitingViews.Type,
  html: OrganizationHtml,
  { codeLoaded }: { readonly codeLoaded: boolean },
) =>
  Effect.gen(function* () {
    const start = waiting === "server view" ? appPage : appsPage;
    const page = yield* Effect.acquireRelease(
      Effect.sync(() =>
        hydrateOrganization(waiting === "server view" ? html.app : html.apps, start, {
          codeLoaded,
        }),
      ),
      (page) => Effect.sync(page.unmount),
    );
    yield* Effect.promise(page.hydrated);
    if (waiting === "browser view") yield* Effect.promise(() => page.set({ route: "app" }));
    return page;
  });

const organizationSwitch = (
  {
    waiting,
    refreshes,
  }: { readonly waiting: typeof waitingViews.Type; readonly refreshes: ReadonlyArray<number> },
  { setup: html }: { readonly setup: OrganizationHtml },
) =>
  Effect.gen(function* () {
    const page = yield* openWaitingView(waiting, html, { codeLoaded: false });
    for (const version of refreshes) yield* Effect.promise(() => page.set({ version }));
    yield* Effect.promise(() => page.set({ organization: "b", route: "apps" }));
    expect({
      otherOrganization: page.pages.filter(
        (shown) => shown.context.split(" ")[0] !== shown.address,
      ),
      last: page.pages.at(-1),
      errors: page.errors,
    }).toEqual({
      otherOrganization: [],
      last: {
        route: "apps",
        address: "b",
        context: detailsOf("b", refreshes.at(-1) ?? 0),
        live: detailsOf("b", refreshes.at(-1) ?? 0),
      },
      errors: [],
    });
  });

const browserViewRefreshes = (
  {
    before,
    after,
  }: { readonly before: ReadonlyArray<number>; readonly after: ReadonlyArray<number> },
  { setup: html }: { readonly setup: OrganizationHtml },
) =>
  Effect.gen(function* () {
    const page = yield* openWaitingView("browser view", html, { codeLoaded: false });
    for (const version of before) yield* Effect.promise(() => page.set({ version }));
    page.loadView();
    yield* Effect.promise(page.drawn);
    for (const version of after) yield* Effect.promise(() => page.set({ version }));
    expect({
      behind: page.pages.filter((shown) => shown.context !== shown.live),
      errors: page.errors,
    }).toEqual({ behind: [], errors: [] });
  });

const commitsPerRefresh = (
  {
    view,
    refreshes,
  }: {
    readonly view: "hydrated server view" | "browser view";
    readonly refreshes: number;
  },
  { setup: html }: { readonly setup: OrganizationHtml },
) =>
  Effect.gen(function* () {
    const page = yield* openWaitingView(
      view === "hydrated server view" ? "server view" : "browser view",
      html,
      { codeLoaded: view === "hydrated server view" },
    );
    if (view === "hydrated server view") yield* Effect.promise(page.drawn);
    yield* Effect.promise(page.deferredWorkCommitted);
    const before = page.commits();
    yield* Effect.forEach(
      Array.from({ length: refreshes }, (_, index) => index + 1),
      (version) => Effect.promise(() => page.set({ version })),
      { discard: true },
    );
    yield* Effect.promise(page.deferredWorkCommitted);
    expect({ commits: page.commits() - before, errors: page.errors }).toEqual({
      commits: refreshes,
      errors: [],
    });
  });

tests(declarations, {
  "page-updates-keep-the-server-view": property(updates, keepsServerView("page"), { setup }),
  "context-changes-keep-the-server-view": property(updates, keepsServerView("layout"), {
    setup,
  }),
  "tab-switch-shows-the-new-tab": property(
    { before: values.check(Schema.isMaxLength(3)), back: Schema.Boolean },
    tabSwitch,
    { setup: Effect.promise(tabsServerHtml), runs: 25 },
  ),
  "organization-switch-shows-the-new-organization": property(
    { waiting: waitingViews, refreshes: values.check(Schema.isMaxLength(3)) },
    organizationSwitch,
    {
      setup: organizationSetup,
      runs: 25,
      regressions: {
        "an app tab opened in the browser is still loading": {
          waiting: "browser view",
          refreshes: [],
        },
      },
    },
  ),
  "browser-views-hold-nothing": property(
    {
      before: values.check(Schema.isMinLength(1), Schema.isMaxLength(3)),
      after: values.check(Schema.isMaxLength(2)),
    },
    browserViewRefreshes,
    { setup: organizationSetup, runs: 25 },
  ),
  "refreshes-commit-once-when-nothing-waits": property(
    {
      view: Schema.Literals(["hydrated server view", "browser view"]),
      refreshes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
    },
    commitsPerRefresh,
    { setup: organizationSetup, runs: 25 },
  ),
});
