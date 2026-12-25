import type { CDPSession, Page } from "playwright-core";

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

interface Session {
  send(method: "Network.setCacheDisabled", params: { cacheDisabled: boolean }): Promise<unknown>;
}
const isSession = (value: unknown): value is Session => typeof field(value, "send") === "function";

// external: Playwright 1.63.0 disables Chromium's HTTP cache whenever a route is installed and has no option to keep it. Requests still pass through every route.
const enableHttpCache = async (page: Page): Promise<boolean> => {
  const connection = field(page, "_connection");
  const toImpl = field(connection, "toImpl");
  if (typeof toImpl !== "function") return false;
  const manager = field(
    field(Reflect.apply(toImpl, connection, [page]), "delegate"),
    "_networkManager",
  );
  const attached = field(manager, "_sessions");
  if (
    typeof manager !== "object" ||
    manager === null ||
    field(manager, "_interceptionCacheDisabled") !== true ||
    !(attached instanceof Map)
  )
    return false;
  const current = [...attached.keys()].filter(isSession);
  Reflect.set(manager, "_interceptionCacheDisabled", false);
  await Promise.all(
    current.map((session) => session.send("Network.setCacheDisabled", { cacheDisabled: false })),
  );
  return current.length > 0;
};

// oxlint-disable-next-line executor/no-module-level-mutable-state -- one report per process; it carries no request data
let reported = false;
export const keepHttpCache = async (page: Page) => {
  const kept = await enableHttpCache(page);
  if (kept || reported) return;
  reported = true;
  console.error("Browser HTTP cache is off: the installed playwright-core cannot keep it on");
};

// external: A service worker can answer requests out of sight of routes and request events.
export const bypassServiceWorkers = async (session: CDPSession) => {
  await session.send("Network.enable");
  await session.send("Network.setBypassServiceWorker", { bypass: true });
};
