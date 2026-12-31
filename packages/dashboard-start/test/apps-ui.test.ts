import {
  AppsPage,
  DashboardProvider,
  DesktopAppActions,
  DesktopDownload,
  InventoryPageSkeleton,
} from "./apps-dom.ts";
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
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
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

tests(declarations, {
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
