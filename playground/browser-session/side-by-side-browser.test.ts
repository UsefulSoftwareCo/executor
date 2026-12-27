import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import type { Page } from "playwright";
import { vi } from "vitest";
import { declaredGrant, profileGrant, type Grant } from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { snapshots } from "../../packages/browser/src/state.ts";
import { reaches, workspace } from "./fixtures.ts";

const contacted = vi.hoisted(() => new Set<unknown>());
vi.mock("node:dns/promises", async (load) => {
  const actual = await load<typeof import("node:dns/promises")>();
  const lookup = (...args: Parameters<typeof actual.lookup>) => {
    contacted.add(args[0]);
    return actual.lookup(...args);
  };
  return { ...actual, lookup };
});

const url = "https://example.com/";
const elsewhere = "https://example.org/";

const setup = async (name: string) => {
  const { executablePath, profileRoot } = await workspace(name);
  const snapshotKey = randomBytes(32).toString("hex");
  const grant = profileGrant(
    declaredGrant({ organization: "local", snapshotKey }, "app_side", url),
    "acc_one",
  );
  if (!grant) throw new Error("Missing grant");
  const options = {
    organization: "local",
    executablePath,
    profileRoot,
    maxContexts: 1,
    tabMs: 60_000,
    publicViewer: true,
  };
  const pages: { page: Page; person: boolean }[] = [];
  const start = () => {
    const runtime = createRuntime(options);
    const page: typeof runtime.page = async (key, use) => {
      const opened = await runtime.page(key, use);
      pages.push({ page: opened, person: use?.person === true });
      return opened;
    };
    return sessions(
      { ...runtime, page },
      snapshots(join(profileRoot, "state"), snapshotKey),
      options,
    );
  };
  let pool = start();
  const latest = (person: boolean) => {
    const found = pages.findLast((entry) => entry.person === person);
    if (!found) throw new Error("Missing page");
    return found.page;
  };
  return {
    restart: async () => {
      await pool.close();
      pool = start();
    },
    erase: () => pool.erase(grant.account),
    async agent(target: Grant = grant) {
      const { tabId } = await pool.invoke(target, "browser_open_tab", { url });
      const invoke = async (name: string, args: object = {}) => {
        const reply = await pool.invoke(target, "browser_" + name, { tabId, ...args });
        return "value" in reply ? reply.value : reply;
      };
      return {
        page: latest(false),
        evaluate: (expression: string) => invoke("eval", { expression }),
        close: () => invoke("close_tab", { keepWarm: true }),
      };
    },
    async person() {
      const { session } = await pool.view(grant, "owner", "open", { width: 800, height: 600 });
      return {
        page: latest(true),
        close: () => pool.view(grant, "owner", "close", { session }),
      };
    },
    async close() {
      await pool.close();
      await rm(profileRoot, { recursive: true, force: true });
    },
  };
};

const signedIn = `new Promise((done) => {
  const check = () => localStorage.getItem("login") && done(localStorage.getItem("login"));
  addEventListener("storage", check);
  check();
})`;
const socketHost = "www.example.net";
const signIn = () => {
  document.cookie = "login=yes; max-age=3600";
  localStorage.setItem("login", "yes");
};
const login = `[document.cookie, localStorage.getItem("login")]`;
const loggedIn = ["login=yes", "yes"];

const trySocket = async (page: Page) => {
  contacted.clear();
  await page.evaluate(
    (host) =>
      new Promise((done) => {
        new WebSocket(`wss://${host}/`).onclose = done;
      }),
    socketHost,
  );
  return contacted.has(socketHost);
};
const fromWorker = (page: Page, address: string, shared: boolean) =>
  page.evaluate(
    ([target, shared]) =>
      new Promise<boolean>((done) => {
        const request = `fetch("${target}", { mode: "no-cors" }).then(() => true, () => false)`;
        const script = shared
          ? `onconnect = ({ ports: [port] }) => ${request}.then((value) => port.postMessage(value))`
          : `${request}.then((value) => postMessage(value))`;
        const source = URL.createObjectURL(new Blob([script]));
        const port = shared ? new SharedWorker(source).port : new Worker(source);
        port.onmessage = ({ data }) => done(data === true);
      }),
    [address, shared] as const,
  );

const expectLimited = async (page: Page) => {
  expect(await reaches(page, url)).toBe(true);
  expect(await reaches(page, elsewhere)).toBe(false);
  for (const shared of [false, true]) expect(await fromWorker(page, elsewhere, shared)).toBe(false);
  expect(await trySocket(page)).toBe(false);
  const popup = page.waitForEvent("popup");
  await page.evaluate((target) => void window.open(target), elsewhere);
  const opened = await popup;
  if (!opened.isClosed()) await opened.waitForEvent("close", { timeout: 5000 });
};

for (const first of ["agent", "person"] as const)
  it(`lets a person and tools share a profile when the ${first} comes first`, async () => {
    const { agent, person, restart, close } = await setup("side-" + first);
    try {
      const early = first === "person" ? await person() : undefined;
      const tool = await agent();
      await tool.evaluate("document.title = 'kept'");
      const running = tool.evaluate(signedIn);
      const viewer = early ?? (await person());
      expect(tool.page.context()).toBe(viewer.page.context());
      await viewer.page.evaluate(signIn);
      expect(await running).toBe("yes");
      expect(await tool.evaluate(login)).toEqual(loggedIn);

      await viewer.page.goto(elsewhere);
      const popup = viewer.page.waitForEvent("popup");
      await viewer.page.evaluate(() => void window.open("https://example.net/"));
      const opened = await popup;
      await opened.waitForURL("https://example.net/");
      expect(await opened.evaluate(() => window.opener !== null)).toBe(true);
      await opened.close();
      await expectLimited(tool.page);
      const second = await agent();
      await expectLimited(second.page);
      expect(await reaches(viewer.page, elsewhere)).toBe(true);
      expect(await trySocket(viewer.page)).toBe(true);

      expect(await viewer.close()).toEqual({ saved: false });
      expect(viewer.page.isClosed()).toBe(true);
      expect(await tool.evaluate("document.title")).toBe("kept");
      await expectLimited(tool.page);
      expect(await second.close()).toMatchObject({ session: "pending" });
      expect(await tool.close()).toMatchObject({ session: "saved" });

      await restart();
      expect(await (await agent()).evaluate(login)).toEqual(loggedIn);
    } finally {
      await close();
    }
  });

it("closes only the tab that fails, and every tab of a deleted account", async () => {
  const { agent, person, erase, close } = await setup("side-failure");
  try {
    const viewer = await person();
    const [failing, working] = [await agent(), await agent()];
    await expect(failing.evaluate(`location.href = "${elsewhere}"`)).resolves.toBeDefined();
    await failing.page.waitForEvent("close").catch(() => undefined);
    await expect(failing.evaluate("1")).rejects.toThrow();
    expect(await working.evaluate("1")).toBe(1);
    expect(viewer.page.isClosed()).toBe(false);

    await erase();
    expect([working, viewer].map(({ page }) => page.isClosed())).toEqual([true, true]);
    await expect(agent()).rejects.toThrow("Unavailable");
  } finally {
    await close();
  }
});
