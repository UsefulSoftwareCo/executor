import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";
import { createElement } from "react";
import { withTsx } from "./tsx.ts";

// external: CI has only Chromium; Firefox and WebKit come from `bunx playwright install`.
const browsers = { chromium, firefox, webkit };
type BrowserName = keyof typeof browsers;

const { EarlyPressesPage } = await withTsx(() => import("./early-presses-page.tsx"));
const { renderToReadableStream } = await import("react-dom/server.edge");

const directory = mkdtempSync(join(tmpdir(), "early-presses-"));
execFileSync("bun", [
  "build",
  fileURLToPath(new URL("./early-presses-client.tsx", import.meta.url)),
  "--target=browser",
  "--production",
  `--outfile=${join(directory, "client.js")}`,
]);
const client = readFileSync(join(directory, "client.js"));
rmSync(directory, { recursive: true });

const gate = () => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};
const loading = () => ({ swap: gate(), code: gate() });
const pages = new Map<string, ReturnType<typeof loading>>();

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const asked = (name: string) => url.searchParams.get(name) ?? "";
  const page = pages.get(asked("page"));
  if (page === undefined) {
    response.writeHead(404).end();
    return;
  }
  if (url.pathname === "/client.js") {
    await page.code.opened;
    response.setHeader("content-type", "text/javascript").end(client);
    return;
  }
  const stream = await renderToReadableStream(
    createElement(EarlyPressesPage, {
      hold: asked("hold") === "yes",
      first: { id: asked("firstId"), name: asked("firstName") },
      data: page.swap.opened.then(() => ({ id: asked("thenId"), name: asked("thenName") })),
      sibling: Promise.resolve("A part of the page"),
    }),
    { bootstrapModules: [`/client.js?page=${asked("page")}`] },
  );
  response.setHeader("content-type", "text/html; charset=utf-8");
  for await (const chunk of stream) response.write(chunk);
  response.end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (address === null || typeof address === "string") throw new Error("The server has no port");

type Person = { readonly id: string; readonly name: string };
type Case = {
  readonly name: string;
  readonly on?: "first" | "second" | "ready";
  readonly people?: readonly [first: Person, then: Person];
  readonly siblingIsLate?: true;
  readonly clientId?: string;
  readonly focusIsOn?: string;
  readonly keysAfterwards?: ReadonlyArray<string>;
  readonly focusAsOnAReadyPage?: true;
  readonly released?: (page: Page) => Promise<unknown>;
  readonly touch?: true;
  readonly loadsForMs?: number;
  readonly press: (page: Page) => Promise<unknown>;
  readonly opens: keyof typeof shown | null;
  readonly acts?: ReadonlyArray<string>;
  readonly lostWithoutHold?: true;
  readonly asWithoutTheScript?: true;
  readonly hangsIn?: BrowserName;
};

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
const account = /^Account/u;
const middleOf = async (page: Page, name: string | RegExp, role: "button" | "tab" = "button") => {
  const box = await page.getByRole(role, { name }).boundingBox();
  if (box === null) throw new Error(`${name} is not on the page`);
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};
const mouse =
  (name: string | RegExp, role: "button" | "tab" = "button") =>
  async (page: Page) =>
    page.mouse.click(...(await middleOf(page, name, role)));
const key = (name: string | RegExp, pressed: string) => async (page: Page) => {
  await button(page, name).focus();
  await page.keyboard.press(pressed);
};
const then =
  (...steps: ReadonlyArray<(page: Page) => Promise<unknown>>) =>
  async (page: Page) => {
    for (const step of steps) await step(page);
  };
const keyOnTab = (name: string, pressed: string) => async (page: Page) => {
  await page.getByRole("tab", { name }).focus();
  await page.keyboard.press(pressed);
};
const mouseDown = (name: string | RegExp) => async (page: Page) => {
  await page.mouse.move(...(await middleOf(page, name)));
  await page.mouse.down();
};
const spaceDown = (name: string | RegExp) => async (page: Page) => {
  await button(page, name).focus();
  await page.keyboard.down(" ");
};
const mouseUp = (page: Page) => page.mouse.up();
const spaceUp = (page: Page) => page.keyboard.up(" ");
const personChanges = async (page: Page) => {
  await page.locator("main[data-live]").waitFor();
  await page.evaluate(() => dispatchEvent(new Event("person-changes")));
  await page.locator('main[data-owner="another person"]').waitFor();
};
const personChangesWithTheFocus = (page: Page) =>
  page.evaluate(() =>
    document.addEventListener("focus", () => dispatchEvent(new Event("person-changes")), {
      capture: true,
      once: true,
    }),
  );
const clickedByATool = (name: string | RegExp) => (page: Page) =>
  button(page, name).evaluate((opener: HTMLElement) => opener.click());
const menu = "Sign out";
const held = { lostWithoutHold: true } as const;

const cases: ReadonlyArray<Case> = [
  { name: "a menu whose button is then swapped", press: mouse(account), opens: menu, ...held },
  { name: "a menu after the swap", on: "second", press: mouse(account), opens: menu, ...held },
  { name: "a panel", on: "second", press: mouse("Filters"), opens: "Filter panel", ...held },
  { name: "a dialog", on: "second", press: mouse("Rename"), opens: "Rename app", ...held },
  { name: "a tab", on: "second", press: mouse("Two", "tab"), opens: "Second panel", ...held },
  {
    name: "a menu, by touch",
    touch: true,
    press: async (page) => page.touchscreen.tap(...(await middleOf(page, account))),
    opens: menu,
    ...held,
  },
  { name: "a menu, with Enter", press: key(account, "Enter"), opens: menu, ...held },
  { name: "a menu, with Space", press: key(account, " "), opens: menu, ...held },
  {
    name: "a dialog, with Enter",
    on: "second",
    press: key("Rename", "Enter"),
    opens: "Rename app",
    ...held,
  },
  { name: "a menu, twice", press: then(mouse(account), mouse(account)), opens: menu },
  {
    name: "the last of two",
    on: "second",
    press: then(mouse("Filters"), mouse("Rename")),
    opens: "Rename app",
  },
  { name: "a button that acts", press: mouse("Delete"), opens: null },
  { name: "a button that acts, with Enter", press: key("Delete", "Enter"), opens: null },
  {
    name: "a button that acts, after a menu",
    press: then(mouse(account), mouse("Delete")),
    opens: null,
  },
  {
    name: "a press beside every button afterwards",
    press: then(mouse(account), (page) => page.mouse.click(700, 500)),
    opens: null,
  },
  {
    name: "a key afterwards",
    press: then(mouse(account), (page) => page.keyboard.press("a")),
    opens: null,
  },
  {
    name: "scrolling afterwards",
    press: then(mouse(account), (page) => page.evaluate(() => window.scrollBy(0, 5))),
    opens: null,
  },
  {
    name: "another address afterwards",
    press: then(mouse(account), (page) =>
      page.evaluate(() => history.pushState(null, "", `${location.href}&other=yes`)),
    ),
    opens: null,
  },
  {
    name: "a button that is another person's after the swap",
    people: [
      { id: "1", name: "Ada" },
      { id: "2", name: "Bob" },
    ],
    press: mouse(account),
    opens: null,
  },
  {
    name: "another person's button under the same name",
    people: [
      { id: "1", name: "Ada" },
      { id: "2", name: "Ada" },
    ],
    press: mouse(account),
    opens: null,
  },
  {
    name: "a person's button that the browser draws for another",
    on: "second",
    clientId: "2",
    press: mouse(account),
    opens: null,
  },
  { name: "a row's menu, which has no identity", on: "second", press: mouse("More"), opens: null },
  {
    name: "a dialog whose button is then swapped",
    press: mouse("Rename"),
    opens: "Rename app",
    ...held,
  },
  {
    name: "a tab, by an assistive tool's click",
    on: "second",
    press: (page) =>
      page.getByRole("tab", { name: "Two" }).evaluate((tab: HTMLElement) => tab.click()),
    opens: "Second panel",
    ...held,
  },
  {
    name: "a tab, with Enter",
    on: "second",
    press: keyOnTab("Two", "Enter"),
    opens: "Second panel",
    ...held,
  },
  {
    name: "a menu, by an assistive tool's click",
    press: clickedByATool(account),
    opens: menu,
    ...held,
  },
  {
    name: "a menu beside a part that arrives late",
    on: "second",
    siblingIsLate: true,
    press: mouse(account),
    opens: menu,
    ...held,
  },
  {
    name: "a menu with Enter, then typing elsewhere",
    on: "second",
    press: then(key(account, "Enter"), (page) => page.getByLabel("Search").focus()),
    opens: null,
    focusIsOn: "Search",
  },
  {
    name: "a dialog with Enter, then the focus elsewhere and away again",
    on: "second",
    press: then(key("Rename", "Enter"), (page) =>
      page.getByLabel("Search").evaluate((search: HTMLElement) => {
        search.focus();
        search.blur();
      }),
    ),
    opens: null,
  },
  {
    name: "a dialog with Space held, and an assistive tool's click before it is released",
    on: "second",
    press: then(spaceDown("Rename"), clickedByATool("Rename")),
    released: then((page) => page.clock.runFor(100), spaceUp),
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a menu whose page gets ready before the mouse is released",
    on: "second",
    press: mouseDown(account),
    released: mouseUp,
    opens: menu,
    ...held,
  },
  {
    name: "a menu that becomes another person's before the mouse is released",
    on: "second",
    press: mouseDown(account),
    released: then(personChanges, mouseUp),
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a dialog that becomes another person's before the mouse is released",
    on: "second",
    press: mouseDown("Rename"),
    released: then(personChanges, mouseUp),
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a menu that becomes another person's before Space is released",
    on: "second",
    press: spaceDown(account),
    released: then(personChanges, spaceUp),
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a menu that becomes another person's as the focus arrives",
    on: "second",
    press: then(personChangesWithTheFocus, clickedByATool(account)),
    opens: null,
  },
  {
    name: "a dialog that becomes another person's as the focus arrives",
    on: "second",
    press: then(personChangesWithTheFocus, clickedByATool("Rename")),
    opens: null,
  },
  {
    name: "a tab that becomes another person's as the focus arrives",
    on: "second",
    press: then(personChangesWithTheFocus, (page) =>
      page.getByRole("tab", { name: "Two" }).evaluate((tab: HTMLElement) => tab.click()),
    ),
    opens: null,
  },
  {
    name: "a dialog that becomes another person's, then a key before the mouse is released",
    on: "second",
    press: mouseDown("Rename"),
    released: then(personChanges, (page) => page.keyboard.press("Shift"), mouseUp),
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a dialog that becomes another person's, then the wheel before the mouse is released",
    on: "second",
    press: mouseDown("Rename"),
    released: then(personChanges, (page) => page.mouse.wheel(0, 1), mouseUp),
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a dialog that becomes another person's, then Shift before Space is released",
    on: "second",
    press: spaceDown("Rename"),
    released: then(personChanges, (page) => page.keyboard.press("Shift"), spaceUp),
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a panel with Space, which repeats and is released before the page is ready",
    on: "second",
    press: async (page) => {
      await spaceDown("Filters")(page);
      await page.keyboard.down(" ");
      await page.keyboard.up(" ");
    },
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a panel with Space twice, and Shift before the second release",
    on: "second",
    press: async (page) => {
      await spaceDown("Filters")(page);
      await page.keyboard.up(" ");
      await page.keyboard.down(" ");
      await page.clock.runFor(50);
      await page.keyboard.press("Shift");
      await page.keyboard.up(" ");
    },
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a dialog with Space held, then Enter and Shift before Space is released",
    on: "second",
    press: async (page) => {
      await spaceDown("Rename")(page);
      await page.keyboard.press("Enter");
      await page.clock.runFor(50);
      await page.keyboard.press("Shift");
      await page.keyboard.up(" ");
    },
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a dialog with Space held, then Enter, and Space repeats before it is released",
    on: "second",
    press: async (page) => {
      await spaceDown("Rename")(page);
      await page.keyboard.press("Enter");
      await page.keyboard.down(" ");
      await page.clock.runFor(50);
      await page.keyboard.press("Shift");
      await page.keyboard.up(" ");
    },
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a panel with Space and Shift, released before the page is ready",
    on: "second",
    press: async (page) => {
      await spaceDown("Filters")(page);
      await page.keyboard.press("Shift");
      await page.keyboard.up(" ");
    },
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a panel that gets ready while Space is held, then Tab at once",
    on: "second",
    press: spaceDown("Filters"),
    released: async (page) => {
      await page.keyboard.up(" ");
      await page.keyboard.press("Tab");
    },
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a menu that becomes another person's while Space repeats",
    on: "second",
    press: spaceDown(account),
    released: then(personChanges, (page) => page.keyboard.down(" "), spaceUp),
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a menu with Enter held down",
    on: "second",
    press: async (page) => {
      await button(page, account).focus();
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
    },
    released: async (page) => {
      await page.clock.runFor(200);
      await page.keyboard.up("Enter");
    },
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a button swapped while the mouse is down",
    // external: Playwright's WebKit 26.6 hangs in this case, also on a page without the script.
    hangsIn: "webkit",
    press: mouseDown("Rename"),
    released: mouseUp,
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "a menu, then a button that acts, both by an assistive tool's click",
    on: "second",
    press: then(clickedByATool(account), clickedByATool("Delete")),
    opens: null,
  },
  {
    name: "a menu held down for longer than three seconds",
    on: "second",
    loadsForMs: 3600,
    press: mouseDown(account),
    released: mouseUp,
    opens: null,
    asWithoutTheScript: true,
  },
  {
    name: "another person's tab under the same name",
    people: [
      { id: "1", name: "Ada" },
      { id: "2", name: "Ada" },
    ],
    press: mouse("Two", "tab"),
    opens: null,
  },
  {
    name: "a tab with Enter, whose button is then swapped",
    press: keyOnTab("Two", "Enter"),
    opens: "Second panel",
    focusIsOn: "Two",
    ...held,
  },
  {
    name: "a tab with Enter, then out of the tabs and back",
    press: keyOnTab("Two", "Enter"),
    keysAfterwards: ["Shift+Tab", "Tab"],
    opens: "Second panel",
    focusAsOnAReadyPage: true,
    ...held,
  },
  {
    name: "a tab chosen only by a press, with Enter",
    press: keyOnTab("Four", "Enter"),
    keysAfterwards: ["Shift+Tab", "Tab"],
    opens: "Fourth panel",
    focusAsOnAReadyPage: true,
    ...held,
  },
  {
    name: "a tab chosen only by a press, with Enter, whose button is then swapped",
    press: keyOnTab("Four", "Enter"),
    opens: "Fourth panel",
    focusIsOn: "Four",
    ...held,
  },
  {
    name: "a tab with the mouse, then out of the tabs and back",
    press: mouse("Two", "tab"),
    keysAfterwards: ["Shift+Tab", "Tab"],
    opens: "Second panel",
    ...held,
  },
  {
    name: "a tab chosen only by a press, with the mouse",
    press: mouse("Four", "tab"),
    opens: "Fourth panel",
    ...held,
  },
  { name: "a page that loads too long", loadsForMs: 3200, press: mouse(account), opens: null },
  {
    name: "a right click",
    press: async (page) =>
      page.mouse.click(...(await middleOf(page, account)), { button: "right" }),
    opens: null,
  },
  { name: "a menu on a ready page", on: "ready", press: mouse(account), opens: menu },
  {
    name: "a button that acts on a ready page",
    on: "ready",
    press: mouse("Delete"),
    opens: null,
    acts: ["delete"],
  },
];

const shown = {
  "Sign out": "account",
  "Row action": "row",
  "Filter panel": "filters",
  "Rename app": "rename",
  "Second panel": "two",
  "Fourth panel": "four",
} as const;
const run = async (browser: Browser, test: Case, hold: boolean) => {
  const { on = "first", loadsForMs = 0 } = test;
  const ada = { id: "1", name: "Ada" };
  const [first, second] = test.people ?? [ada, ada];
  const id = String(pages.size);
  const parts = loading();
  pages.set(id, parts);
  const context = await browser.newContext({ hasTouch: test.touch === true });
  try {
    const page = await context.newPage();
    await page.clock.install();
    const errors: Array<string> = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const query = new URLSearchParams({
      page: id,
      hold: hold ? "yes" : "no",
      sibling: test.siblingIsLate === true ? "late" : "",
      firstId: first.id,
      firstName: first.name,
      thenId: second.id,
      clientId: test.clientId ?? second.id,
      thenName: second.name,
    });
    await page.goto(`http://127.0.0.1:${address.port}/?${query}`, { waitUntil: "commit" });
    await page.locator('main[data-copy="first"]').waitFor();
    if (on === "first") await test.press(page);
    parts.swap.open();
    await page.locator('main[data-copy="second"]').waitFor();
    if (on === "second") await test.press(page);
    await page.clock.runFor(loadsForMs);
    parts.code.open();
    await page.getByText("ready", { exact: true }).waitFor();
    if (test.siblingIsLate !== true) await page.locator("main[data-live]").waitFor();
    if (on === "ready") await test.press(page);
    await test.released?.(page);
    await page.clock.runFor(1000);
    for (const pressed of test.keysAfterwards ?? []) await page.keyboard.press(pressed);
    if (test.siblingIsLate === true) {
      await page.evaluate(() => dispatchEvent(new Event("sibling-arrives")));
      await page.clock.runFor(1000);
    }
    const open: Array<string> = [];
    for (const text of Object.keys(shown))
      if (await page.getByText(text, { exact: true }).isVisible()) open.push(text);
    const acts: unknown = await page.evaluate(() => Reflect.get(window, "acted") ?? []);
    const focus = await page.evaluate(() => {
      const focused = document.activeElement;
      return focused?.getAttribute("aria-label") ?? focused?.textContent?.trim();
    });
    if (hold && test.focusIsOn !== undefined && focus !== test.focusIsOn)
      errors.push(`the focus is on ${focus}`);
    const late: boolean = await page.evaluate(() =>
      (Reflect.get(window, "executorEarlyPresses") ?? []).some(
        ({ outcome }: { readonly outcome: string }) => outcome === "opened",
      ),
    );
    return { late, focus, open: open.join(), report: JSON.stringify({ open, acts, errors }) };
  } finally {
    await context.close();
  }
};

let failed = 0;
const names = process.argv.slice(2).filter((name): name is BrowserName => name in browsers);
const only = process.argv.find((argument) => argument.startsWith("--only="))?.slice(7) ?? "";
for (const name of names.length > 0 ? names : (["chromium", "firefox", "webkit"] as const)) {
  const browser = await browsers[name].launch();
  for (const test of cases.filter((one) => one.name.includes(only) && one.hangsIn !== name)) {
    const open = test.opens === null ? [] : [test.opens];
    const once = open.map((text) => `open ${shown[text]}`);
    const without = test.asWithoutTheScript === true ? await run(browser, test, false) : undefined;
    const wanted = without?.report ?? JSON.stringify({ open, acts: test.acts ?? once, errors: [] });
    const { report, focus, late } = await run(browser, test, true);
    const usualFocus =
      test.focusAsOnAReadyPage === true
        ? (await run(browser, { ...test, on: "ready" }, true)).focus
        : without === undefined
          ? focus
          : without.focus;
    const lost = test.lostWithoutHold !== true || (await run(browser, test, false)).open === "";
    const ok =
      report === wanted &&
      lost &&
      focus === usualFocus &&
      !(late && test.asWithoutTheScript === true);
    if (!ok) failed += 1;
    console.log(
      `${ok ? "ok  " : "FAIL"} ${name}: ${test.name}${report === wanted ? "" : ` | wanted ${wanted}, got ${report}`}${lost ? "" : " | opens without the hold too"}${focus === usualFocus ? "" : ` | the focus is on ${focus}, usually on ${usualFocus}`}`,
    );
  }
  await browser.close();
}
server.close();
console.log(failed === 0 ? "All as expected." : `${failed} not as expected.`);
process.exitCode = failed === 0 ? 0 : 1;
