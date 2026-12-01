import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import { Browser } from "./browser.ts";
import { Evidence } from "./evidence.ts";
import { McpClient } from "./mcp-client.ts";
import { selfHostAppsHostSetup } from "./self-host-apps.ts";

const panelLabels = [
  "App accounts",
  "Settings the app declares",
  "App runs",
  "App calls",
  "App runs preview",
];

const watchPanels = (labels: ReadonlyArray<string>) => {
  const removed: Array<{ readonly label: string; readonly element: Element }> = [];
  Object.assign(window, { appHostPanelsRemoved: removed });
  const look = (node: Node) => {
    if (!(node instanceof Element)) return;
    for (const element of [node, ...Array.from(node.querySelectorAll("[aria-label]"))]) {
      const label = element.getAttribute("aria-label");
      if (label !== null && labels.includes(label)) removed.push({ label, element });
    }
  };
  new MutationObserver((records) => {
    for (const record of records) record.removedNodes.forEach(look);
  }).observe(document, { childList: true, subtree: true });
};

const panelApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider, Settings } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
const Key = Provider.apiKey({ name: "Panel key service", label: "API key", hosts: ["api.example.com"] });
export const accounts = Accounts.declare({ user: { key: Key } });
export const settings = Settings.declare({ MODE: Settings.text("Mode", { default: "a" }) });
export const app = HttpRouter.add("GET", "/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
  },
];

export const panelViews = [
  { view: "accounts", panel: "App accounts" },
  { view: "settings", panel: "Settings the app declares" },
  { view: "runs", panel: "App runs" },
  { view: "calls", panel: "App calls" },
  { view: "overview", panel: "App runs preview" },
] as const;

export const panelsServerRenderedAndKept = Effect.gen(function* () {
  const browser = yield* Browser;
  const evidence = yield* Evidence;
  const { actors, deploy } = yield* selfHostAppsHostSetup;
  const app = yield* deploy(
    actors.owner,
    `Panels ${randomUUID().slice(0, 8)}`,
    panelApp("app-host-panels"),
  );
  yield* browser.login(actors.owner);
  const pageErrors: Array<string> = [];
  yield* browser.use("Watch the panels and the page's errors", (page) => {
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") pageErrors.push(message.text());
    });
    return page.addInitScript(watchPanels, panelLabels);
  });
  const results: Array<{
    readonly view: string;
    readonly inServerHtml: boolean;
    readonly discardedWhileHydrating: ReadonlyArray<string>;
    readonly errors: ReadonlyArray<string>;
  }> = [];
  for (const { view, panel } of panelViews) {
    const path = `/org/${actors.organization.slug}/apps/${app.id}?view=${view}`;
    const before = pageErrors.length;
    const html = yield* browser.use(`Open the app's ${view} on a fresh page load`, (page) =>
      page.goto(path).then((response) => response?.text() ?? ""),
    );
    yield* browser.use(`The app's ${view} shows its panel`, (page) =>
      page.locator(`[aria-label="${panel}"]`).first().waitFor(),
    );
    yield* browser.use(`The app's ${view} has settled`, (page) =>
      page.waitForLoadState("networkidle"),
    );
    const removed = yield* browser.use(`Which panels the ${view} removed`, (page) =>
      page.evaluate(() => {
        const removed =
          (
            window as unknown as {
              appHostPanelsRemoved?: Array<{ readonly label: string; readonly element: Element }>;
            }
          ).appHostPanelsRemoved ?? [];
        return {
          discarded: removed
            .filter(({ element }) => !element.isConnected)
            .map(({ label }) => label),
          movedIntoPlace: removed
            .filter(({ element }) => element.isConnected)
            .map(({ label }) => label),
        };
      }),
    );
    yield* evidence.json(`removed-${view}.json`, removed);
    results.push({
      view,
      inServerHtml: html.includes(`aria-label="${panel}"`),
      discardedWhileHydrating: removed.discarded.filter((label) => label === panel),
      errors: pageErrors.slice(before).filter((text) => /hydrat|suspend|lazy|chunk/iu.test(text)),
    });
  }
  yield* evidence.json("app-host-panels.json", results);
  expect(
    results,
    "each panel is in the server's HTML, the element it sent is never thrown away and rebuilt while the page hydrates (moving the streamed HTML into place is not a removal), and nothing about hydration fails",
  ).toEqual(
    panelViews.map(({ view }) => ({
      view,
      inServerHtml: true,
      discardedWhileHydrating: [],
      errors: [],
    })),
  );
}).pipe(Effect.provide(McpClient.layer));
