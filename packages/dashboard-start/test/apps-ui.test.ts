import {
  AppsPage,
  DashboardDocument,
  DashboardProvider,
  DesktopAppActions,
  DesktopDownload,
  InventoryPageSkeleton,
} from "./apps-dom.ts";
import { readFileSync } from "node:fs";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { App } from "@executor-js/sdk";
import type { CatalogIcons } from "@executor-js/ui/contracts/icons";
import type { AppLinkProps, Inventory } from "@executor-js/ui/contracts/dashboard";
import {
  desktopDownloadTargets,
  desktopReleaseSource,
  fetchDesktopRelease,
} from "@executor-js/ui/contracts/desktop-download";
import { Effect, Schema } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { JSDOM, VirtualConsole } from "jsdom";
import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import declarations from "./apps-ui.verifies.ts";

const page = Effect.acquireRelease(
  Effect.sync(() => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    return {
      container,
      render: (element: ReactNode) =>
        Effect.promise(async () => {
          await act(async () => root.render(element));
        }),
      unmount: async () => {
        await act(async () => root.unmount());
        container.remove();
      },
    };
  }),
  ({ unmount }) => Effect.promise(unmount),
);

const executor = Schema.decodeUnknownSync(App)({
  id: "app_executor",
  slug: "executor",
  code: "code_executor",
  owner: "executor-local",
  repository: null,
  activeVersion: "dpl_executor",
  copiedFrom: null,
  name: "Executor",
  requirements: { accounts: {} },
  createdAt: new Date(0),
});
const AppLink = ({ children, className }: AppLinkProps) =>
  createElement("a", { className }, children);
const catalogUrl = "https://example.org/conflicting-icon.png";
const list = (apps: Inventory["apps"], filtered: boolean, settled = true) => {
  const bindings = {
    catalogIcons: Atom.make<CatalogIcons>({
      settled,
      byPackage: settled ? new Map([["executor", [{ src: catalogUrl }]]]) : new Map(),
      byName: settled ? new Map([["executor", [{ src: catalogUrl }]]]) : new Map(),
    }),
    AppLink,
    AccountLink: () => null,
    children: createElement(AppsPage, {
      query: Atom.make(
        AsyncResult.success<Inventory>({ apps, accounts: [], appLinks: [], links: [] }),
      ),
      Failure: () => null,
      action: createElement("button", null, "Add app"),
      connect: null,
      filters: createElement("button", null, "Filters"),
      filtered,
      empty: filtered ? "No apps match these filters" : "No apps available",
    }),
  };
  return createElement(DashboardProvider, bindings);
};

const viewKey = "executor.apps.view";
const savedView = (value: string) =>
  Effect.acquireRelease(
    Effect.sync(() => localStorage.setItem(viewKey, value)),
    () => Effect.sync(() => localStorage.removeItem(viewKey)),
  );
const blockedStorage = Effect.acquireRelease(
  Effect.sync(() => {
    const prototype = window.Storage.prototype;
    const { getItem, setItem } = prototype;
    const refused: Array<string> = [];
    const errors: Array<string> = [];
    const refuse = (method: string) => () => {
      refused.push(method);
      throw new window.DOMException("Blocked", "SecurityError");
    };
    const report = (event: ErrorEvent) => {
      errors.push(event.message);
      event.preventDefault();
    };
    prototype.getItem = refuse("getItem");
    prototype.setItem = refuse("setItem");
    window.addEventListener("error", report);
    return {
      refused,
      errors,
      restore: () => {
        window.removeEventListener("error", report);
        Object.assign(prototype, { getItem, setItem });
      },
    };
  }),
  ({ restore }) => Effect.sync(restore),
);

const dashboardStyles = readFileSync(
  new URL(import.meta.resolve("@executor-js/ui/dashboard/styles")),
  "utf8",
);
const appsDocument = () => {
  const inventory = createElement(
    Fragment,
    null,
    list([executor], false),
    createElement(InventoryPageSkeleton, { kind: "apps" }),
  );
  const shell = { build: "lab", children: inventory };
  const provided = {
    router: createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() }),
    children: createElement(DashboardDocument, shell),
  };
  return createElement(RouterContextProvider, provided);
};
const routerGlobals = Effect.acquireRelease(
  Effect.sync(() => Object.assign(globalThis, { self: window })),
  () => Effect.sync(() => Reflect.deleteProperty(globalThis, "self")),
);
const servedBeforeReact = (html: string, state: "nothing" | "list" | "cards" | "blocked") =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const { window } = new JSDOM(`<!doctype html>${html}`, {
        url: "https://dashboard.example.org",
        runScripts: "dangerously",
        pretendToBeVisual: true,
        virtualConsole: new VirtualConsole(),
        beforeParse: (page) => {
          if (state === "blocked")
            page.Storage.prototype.getItem = () => {
              throw new page.DOMException("Blocked", "SecurityError");
            };
          else if (state !== "nothing") page.localStorage.setItem(viewKey, state);
        },
      });
      return window;
    }),
    (window) => Effect.sync(() => window.close()),
  );
const stylesheetDraws = (window: JSDOM["window"]) => {
  const style = window.document.createElement("style");
  style.textContent = dashboardStyles;
  window.document.head.append(style);
  const layout = (selector: string) => {
    const element = window.document.querySelector(selector);
    if (element === null) return "missing";
    return window.getComputedStyle(element).flexDirection === "column" ? "list" : "cards";
  };
  const marked = Array.from(window.document.querySelectorAll('[aria-label="Apps view"] button'))
    .filter((button) => window.getComputedStyle(button).backgroundColor !== "rgba(0, 0, 0, 0)")
    .map((button) => button.textContent);
  const result = {
    page: layout(".app-cards"),
    placeholder: layout('[aria-label="Loading apps"]'),
    marked,
  };
  style.remove();
  return result;
};
const pressed = (window: JSDOM["window"]) =>
  Array.from(window.document.querySelectorAll('[aria-label="Apps view"] button'), (button) => [
    button.textContent,
    button.getAttribute("aria-pressed"),
  ]);

tests(declarations, {
  "saved-view-first-paint": property(
    {},
    () =>
      Effect.forEach(["nothing", "list", "cards", "blocked"] as const, (state) =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* routerGlobals;
            const expected = state === "cards" ? "cards" : "list";
            const window = yield* servedBeforeReact(renderToString(appsDocument()), state);
            const first = stylesheetDraws(window);
            expect(first.page).toBe(expected);
            expect(first.placeholder).toBe(expected);
            expect(first.marked).toEqual([expected === "cards" ? "Cards" : "List"]);
            expect(pressed(window)).toEqual([
              ["Cards", null],
              ["List", null],
            ]);
            if (state === "blocked") yield* blockedStorage;
            else if (state !== "nothing") yield* savedView(state);
            const errors: Array<string> = [];
            const { error } = console;
            console.error = (...values: Array<unknown>) =>
              errors.push(values.map(String).join(" "));
            const root = yield* Effect.promise(async () =>
              act(async () =>
                hydrateRoot(window.document, appsDocument(), {
                  onRecoverableError: (cause) => errors.push(String(cause)),
                }),
              ),
            ).pipe(Effect.ensuring(Effect.sync(() => Object.assign(console, { error }))));
            expect(errors).toEqual([]);
            expect(pressed(window)).toEqual([
              ["Cards", String(expected === "cards")],
              ["List", String(expected === "list")],
            ]);
            const after = stylesheetDraws(window);
            expect(after.page).toBe(expected);
            expect(after.placeholder).toBe(expected);
            yield* Effect.promise(async () => act(async () => root.unmount()));
          }),
        ),
      ),
    { runs: 1 },
  ),
  "route-skeleton-saved-view": property(
    {},
    () =>
      Effect.gen(function* () {
        yield* savedView("cards");
        const { container, render } = yield* page;
        yield* render(createElement(InventoryPageSkeleton, { kind: "apps" }));
        const loading = container.querySelector('[aria-label="Loading apps"]');
        expect(loading?.getAttribute("data-apps-view")).toBe("cards");
      }),
    { runs: 1 },
  ),
  "blocked-storage": property(
    {},
    () =>
      Effect.gen(function* () {
        const storage = yield* blockedStorage;
        const { container, render } = yield* page;
        yield* render(list([executor], false));
        const button = (name: string) =>
          Array.from(container.querySelectorAll('[aria-label="Apps view"] button')).find(
            (item) => item.textContent === name,
          );
        expect(button("List")?.getAttribute("aria-pressed")).toBe("true");
        yield* Effect.promise(async () => {
          await act(async () => {
            button("Cards")?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
          });
        });
        expect(button("Cards")?.getAttribute("aria-pressed")).toBe("true");
        expect(container.querySelector(".app-cards")?.getAttribute("data-apps-view")).toBe("cards");
        expect(storage.refused).toContain("getItem");
        expect(storage.refused).toContain("setItem");
        expect(storage.errors).toEqual([]);
      }),
    { runs: 1 },
  ),
  "executor-icon": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        const hosted = {
          ...executor,
          copiedFrom: {
            name: "executor",
            reference: "https://example.org/openapi.json",
            commit: null,
          },
        };
        for (const app of [executor, hosted]) {
          yield* render(list([app], false, false));
          const icon = container.querySelector(".app-card .provider-icon img");
          expect(icon?.getAttribute("src")).toBe("/favicon.png");
          expect(container.querySelector('[data-icon="loading"]')).toBeNull();
          yield* render(list([app], false));
          expect(container.querySelector(".app-card .provider-icon img")).toBe(icon);
          expect(icon?.getAttribute("src")).toBe("/favicon.png");
        }
        yield* render(list([{ ...executor, name: "Other app" }], false, false));
        expect(container.querySelector('[data-icon="loading"]')).not.toBeNull();
        const own = "https://example.org/declared.png";
        yield* render(
          list(
            [{ ...executor, requirements: { accounts: {}, icons: [{ src: own }] } }],
            false,
            false,
          ),
        );
        expect(container.querySelector(".app-card img")?.getAttribute("src")).toBe(own);
      }),
    { runs: 1 },
  ),
  "filtered-empty": property(
    {},
    () =>
      Effect.gen(function* () {
        const { container, render } = yield* page;
        yield* render(list([executor], false));
        const search = container.querySelector("input");
        const add = container.querySelector("header button");
        expect(search?.getAttribute("placeholder")).toContain("Search apps");
        expect(add?.textContent).toBe("Add app");
        yield* render(list([], true));
        expect(container.textContent).toContain("No apps match these filters");
        expect(container.querySelector("input")).toBe(search);
        expect(container.querySelector("header button")).toBe(add);
        yield* render(list([executor], false));
        expect(container.querySelector("input")).toBe(search);
        expect(container.querySelector(".app-card")?.textContent).toContain("Executor");
        yield* render(list([], false));
        expect(container.querySelector("input")).toBeNull();
        expect(container.querySelector("header button")).toBeNull();
      }),
    { runs: 1 },
  ),
  "other-platforms": property(
    {},
    () =>
      Effect.gen(function* () {
        const { render, container } = yield* page;
        const source = desktopReleaseSource("2");
        const tag = "executor@2.0.0";
        const assets = desktopDownloadTargets.map(({ asset, os }) => ({
          name: "Executor" + asset,
          browser_download_url: `https://example.org/${os}`,
        }));
        const { fetch } = globalThis;
        globalThis.fetch = async (url) =>
          Response.json(
            String(url).includes("/git/matching-refs/")
              ? [{ ref: `refs/tags/${tag}` }]
              : { tag_name: tag, draft: false, assets },
          );
        const saved = yield* Effect.promise(() => fetchDesktopRelease(source)).pipe(
          Effect.ensuring(Effect.sync(() => Object.assign(globalThis, { fetch }))),
        );
        expect(saved?.tag).toBe(tag);
        for (const platform of ["Macintosh", "Windows"]) {
          Object.defineProperty(navigator, "userAgent", {
            value: `Mozilla/5.0 (${platform})`,
            configurable: true,
          });
          yield* render(
            createElement(DesktopAppActions, {
              app: "app_example",
              handoff: { name: "Example" },
              ui: { status: "ready", browserOpen: null },
            }),
          );
          yield* Effect.promise(async () => {
            await act(async () => container.querySelector("button")?.click());
          });
          const dialog = document.querySelector('[role="dialog"]');
          const trigger = dialog?.querySelector('[aria-haspopup="menu"]');
          expect(trigger?.textContent).toContain("Other platforms");
          yield* Effect.promise(async () => {
            await act(async () => {
              trigger?.dispatchEvent(
                new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
              );
            });
          });
          const menu = document.querySelector('[role="menu"]');
          expect(menu).not.toBeNull();
          expect(dialog?.contains(menu)).toBe(false);
          const mac = ["Download for Mac", "https://example.org/mac-arm64"];
          const intel = ["Download for Mac (Intel)", "https://example.org/mac-x64"];
          const windows = ["Download for Windows", "https://example.org/win-x64"];
          expect(
            Array.from(menu?.querySelectorAll("a") ?? [], (a) => [a.textContent, a.href]),
          ).toEqual(platform === "Macintosh" ? [intel, windows] : [mac, intel]);
          yield* render(
            createElement(DesktopDownload, {
              targets: desktopDownloadTargets,
              fallback: "/downloads",
            }),
          );
          expect(container.querySelector("details summary")?.textContent).toContain(
            "Other platforms",
          );
        }
      }),
    { runs: 1 },
  ),
});
