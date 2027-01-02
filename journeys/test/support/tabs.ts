import type { Page } from "@executor-js/lab";

export const showTab = (page: Page, state: "visible" | "hidden") =>
  page.evaluate((shown) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => shown });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  }, state);

export const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open: () => open(), opened };
};
