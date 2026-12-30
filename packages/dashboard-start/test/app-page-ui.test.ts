import { AppDetailLayout, DashboardProvider, DesktopAppActions } from "./apps-dom.ts";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { App } from "@executor-js/sdk";
import type { CatalogIcons } from "@executor-js/ui/contracts/icons";
import type { AppLinkProps, AppView } from "@executor-js/ui/contracts/dashboard";
import { Effect, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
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
});
