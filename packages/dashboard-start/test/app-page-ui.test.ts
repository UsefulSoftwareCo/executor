import {
  AppDeleting,
  AppDetailLayout,
  AppDetailLoading,
  AppRuns,
  AppSettings,
  AppsPage,
  DashboardProvider,
  DesktopAppActions,
} from "./apps-dom.ts";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { App } from "@executor-js/sdk";
import type { CatalogIcons } from "@executor-js/ui/contracts/icons";
import type { AppLinkProps, AppView, Inventory } from "@executor-js/ui/contracts/dashboard";
import { Cause, Effect, Schema } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import declarations from "./app-page-ui.verifies.ts";

const page = Effect.acquireRelease(
  Effect.sync(() => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    return {
      container,
      render: (children: ReactNode) => {
        const dashboard = {
          catalogIcons: Atom.make<CatalogIcons>({
            settled: true,
            byPackage: new Map(),
            byName: new Map(),
          }),
          AppLink,
          AccountLink: () => null,
          children,
        };
        return Effect.promise(() =>
          act(async () => root.render(createElement(DashboardProvider, dashboard))),
        );
      },
      unmount: async () => {
        await act(async () => root.unmount());
        container.remove();
      },
    };
  }),
  ({ unmount }) => Effect.promise(unmount),
);

const heldTimers = Effect.acquireRelease(
  Effect.sync(() => {
    const original = window.setTimeout;
    const held: Array<() => void> = [];
    window.setTimeout = Object.assign(
      (run: TimerHandler) => (typeof run === "function" ? held.push(() => run()) : 0),
      original,
    );
    return { held, original };
  }),
  ({ original }) =>
    Effect.sync(() => {
      window.setTimeout = original;
    }),
).pipe(Effect.map(({ held }) => held));

const AppLink = ({ children, className }: AppLinkProps) =>
  createElement("a", { className }, children);

const decode = Schema.decodeUnknownSync(App);
const record = {
  id: "app_notes",
  slug: "notes",
  code: "code_notes",
  owner: "executor-local",
  repository: null,
  copiedFrom: null,
  name: "Notes",
  requirements: { accounts: {} },
  createdAt: new Date(0),
};
const today = decode({ ...record, activeVersion: "dpl_today" });
const saved = decode({ ...record, activeVersion: null });
const next = decode({
  ...record,
  activeVersion: null,
  hostDeployment: "dpl_next",
  accounts: {
    declared: [
      {
        name: "tracker",
        scope: "user",
        provider: "prv_tracker",
        definition: { name: "Tracker", auth: {} },
        profile: false,
      },
    ],
    url: null,
  },
});

const shared = ["Overview", "Accounts", "Tools", "Skills"];
const ending = ["Source", "Versions", "Settings"];
const todaysTabs = [...shared, "Workflows", "Schedules", "Webhooks", ...ending];
const nextTabs = [...shared, "Runs", "Calls", ...ending];

const layout = (app: App | undefined, view: AppView) => {
  const shown = {
    app,
    view,
    canInspectSource: true,
    back: null,
    children: createElement("p", null, view),
  };
  return createElement(AppDetailLayout, shown);
};
const loading = (app: App, view: AppView) =>
  createElement(AppDetailLoading, { app, view, canEdit: true });
const tabs = (container: Element) =>
  Array.from(container.querySelectorAll("nav > *"), (tab) => tab.textContent).filter(Boolean);

tests(declarations, {
  "tabs-follow-the-record": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        yield* render(layout(undefined, "overview"));
        expect(tabs(container)).toEqual(todaysTabs);
        expect(container.querySelector('nav [data-slot="skeleton"]')).toBeNull();
        yield* render(layout(next, "overview"));
        expect(tabs(container)).toEqual(nextTabs);
        yield* render(layout(today, "overview"));
        expect(tabs(container)).toEqual(todaysTabs);
        for (const view of ["runs", "calls"] as const) {
          yield* render(layout(undefined, view));
          expect(tabs(container)).toEqual(nextTabs);
        }
        for (const view of ["workflows", "schedules", "webhooks"] as const) {
          yield* render(layout(undefined, view));
          expect(tabs(container)).toEqual(todaysTabs);
        }
      }),
    { runs: 1 },
  ),
  "says-it-is-being-deleted": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        const deleting = { ...next, deleting: true as const };
        const list = (app: App) =>
          createElement(AppsPage, {
            query: Atom.make(
              AsyncResult.success<Inventory>({
                apps: [app],
                accounts: [],
                appLinks: [],
                links: [],
              }),
            ),
            Failure: () => null,
            action: null,
            connect: null,
          });
        yield* render(list(next));
        expect(container.querySelector(".app-card")?.textContent).not.toContain("Deleting…");
        yield* render(list(deleting));
        expect(container.querySelector(".app-card")?.textContent).toContain("Deleting…");
        yield* render(layout(next, "overview"));
        expect(container.querySelector("nav")?.closest("[hidden]")).toBeNull();
        yield* render(layout(deleting, "overview"));
        expect(container.querySelector("nav")?.closest("[hidden]")).not.toBeNull();
        yield* render(createElement(AppDeleting, { gone: false }));
        expect(container.textContent).toContain("You can leave this page.");
        yield* render(createElement(AppDeleting, { gone: true }));
        expect(container.textContent).toContain("Its files and data are gone.");
        expect(container.textContent).not.toContain("You can leave this page.");
      }),
    { runs: 1 },
  ),
  "page-actions-keep-room": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        const actions = (likely: boolean) =>
          createElement(DesktopAppActions, {
            app: next.id,
            handoff: { name: next.name },
            ui: { status: "checking", likely },
          });
        yield* render(actions(true));
        expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBe(2);
        yield* render(actions(false));
        expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBe(0);
      }),
    { runs: 1 },
  ),
  "placeholders-match": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        const headings = () =>
          Array.from(container.querySelectorAll("h3"), (heading) => heading.textContent);
        yield* render(loading(next, "overview"));
        expect(headings()).toEqual(["Accounts", "Tools", "Skills", "Runs", "Source"]);
        yield* render(loading(today, "overview"));
        expect(headings()).toEqual(["Accounts", "Tools", "Skills", "Workflows", "Source"]);
        yield* render(loading(next, "accounts"));
        expect(headings()).toEqual(["Accounts"]);
        expect(container.textContent).toContain("tracker");
        yield* render(loading(next, "runs"));
        expect(headings()).toEqual(["Recent runs"]);
        yield* render(loading(next, "calls"));
        expect(headings()).toEqual(["Recent calls"]);
        yield* render(loading(saved, "source"));
        expect(container.textContent).toContain("Not deployed");
        yield* render(loading(today, "source"));
        expect(container.textContent).not.toContain("Not deployed");
      }),
    { runs: 1 },
  ),
  "nothing-below-an-unread-part": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        const settings = (read: AsyncResult.AsyncResult<string>) =>
          createElement(AppSettings, {
            app: next,
            after: [Atom.make(read)],
            deleteAction: createElement("button", null, "Delete app"),
          });
        yield* render(settings(AsyncResult.initial()));
        expect(container.textContent).toContain("App name");
        expect(container.querySelector("button")).toBeNull();
        yield* render(settings(AsyncResult.success("read")));
        expect(container.querySelector("button")?.textContent).toBe("Delete app");
        yield* render(settings(AsyncResult.failure(Cause.die("unreadable"))));
        expect(container.querySelector("button")?.textContent).toBe("Delete app");
        const updates = (read: AsyncResult.AsyncResult<string>) =>
          createElement(AppSettings, {
            app: today,
            afterUpdates: [Atom.make(read)],
            copyAction: createElement("button", null, "Make a copy"),
          });
        yield* render(updates(AsyncResult.initial()));
        expect(container.querySelector("button")).toBeNull();
        yield* render(updates(AsyncResult.success("on")));
        expect(container.querySelector("button")?.textContent).toBe("Make a copy");
      }),
    { runs: 1 },
  ),
  "names-wait-for-members": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        const run = {
          run: "run_tidy",
          kind: "workflow" as const,
          name: "Tidy",
          status: "completed" as const,
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: null,
          wakeAt: null,
          executions: 1,
          error: null,
          caller: "user_ada",
          forUser: null,
        };
        const query = Atom.make(AsyncResult.success({ runs: [run] }));
        const runs = (loading: boolean, name?: string) =>
          createElement(AppRuns, {
            runs: query,
            detail: () => Atom.make(AsyncResult.initial()),
            actions: () => null,
            Failure: () => null,
            people: { loading, nameOf: () => name },
          });
        yield* render(runs(true));
        expect(container.textContent).toContain("Started by");
        expect(container.textContent).not.toContain("no longer in the organization");
        yield* render(runs(false, "Ada"));
        expect(container.textContent).toContain("Started by Ada");
        yield* render(runs(false));
        expect(container.textContent).toContain("Someone no longer in the organization (user_ada)");
      }),
    { runs: 1 },
  ),
  "reads-start-together": property(
    {},
    () =>
      Effect.gen(function* () {
        const { render } = yield* page;
        const started: Array<string> = [];
        const unanswered = (name: string) =>
          Atom.make(() => {
            started.push(name);
            return AsyncResult.initial();
          });
        yield* render(
          createElement(AppSettings, {
            app: next,
            after: [unanswered("groups"), unanswered("settings")],
          }),
        );
        expect(started.toSorted()).toEqual(["groups", "settings"]);
      }),
    { runs: 1 },
  ),
  "an-unanswered-read-hides-nothing-for-good": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        const timers = yield* heldTimers;
        const settings = createElement(AppSettings, {
          app: next,
          after: [Atom.make(AsyncResult.initial()), Atom.make(AsyncResult.initial())],
          deleteAction: createElement("button", null, "Delete app"),
        });
        expect(renderToString(settings)).toContain("<button>Delete app</button>");
        yield* render(settings);
        expect(container.querySelector("button")).toBeNull();
        yield* Effect.promise(() => act(async () => timers.forEach((run) => run())));
        expect(container.querySelector("button")?.textContent).toBe("Delete app");
      }),
    { runs: 1 },
  ),
});
