import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import ts from "typescript-5";

const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://dashboard.example.org",
  pretendToBeVisual: true,
});
Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  Node: window.Node,
  NodeFilter: window.NodeFilter,
  CustomEvent: window.CustomEvent,
  MutationObserver: window.MutationObserver,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  sessionStorage: window.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
Object.defineProperty(globalThis, "localStorage", {
  value: window.localStorage,
  configurable: true,
});

// external: The test runner loads modules with Node, which strips TS but cannot load JSX.
const hooks = registerHooks({
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
export const { AppsPage } = await import("@executor-js/ui/dashboard/apps");
export const { DashboardProvider } = await import("@executor-js/ui/dashboard/context");
export const { DesktopAppActions } = await import("@executor-js/ui/dashboard/desktop-app");
export const { DesktopDownload } = await import("@executor-js/ui/dashboard/desktop-download");
export const { InventoryPageSkeleton } = await import("@executor-js/ui/dashboard/loading");
hooks.deregister();
