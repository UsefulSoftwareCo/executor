import { JSDOM } from "jsdom";
import { withTsx } from "./tsx.ts";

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

export const [
  { AppsPage },
  { DashboardProvider },
  { DesktopAppActions },
  { DesktopDownload },
  { AppDetailLayout },
  { AppDetailLoading },
  { AppSettings },
  { AppRuns },
  { InventoryPageSkeleton },
  { DashboardDocument },
] = await withTsx(() =>
  Promise.all([
    import("@executor-js/ui/dashboard/apps"),
    import("@executor-js/ui/dashboard/context"),
    import("@executor-js/ui/dashboard/desktop-app"),
    import("@executor-js/ui/dashboard/desktop-download"),
    import("@executor-js/ui/dashboard/app-detail"),
    import("@executor-js/ui/dashboard/app-loading"),
    import("@executor-js/ui/dashboard/app-settings"),
    import("@executor-js/ui/dashboard/app-runs"),
    import("@executor-js/ui/dashboard/loading"),
    import("@executor-js/dashboard-start/shell"),
  ]),
);
