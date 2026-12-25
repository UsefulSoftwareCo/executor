import { EventEmitter } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import type { Page } from "playwright";
import { beforeEach, vi } from "vitest";
import { startBrowse } from "../../packages/browser/src/browse.ts";
import { startBrowserHost } from "../../packages/browser/src/host.ts";
import { keepHttpCache } from "../../packages/browser/src/http-cache.ts";
import {
  liveProfiles,
  type SessionOptions,
  type ToolTab,
  type ViewerTab,
  type WatchTab,
} from "../../packages/browser/src/live-profiles.ts";
import { declaredGrant, profileGrant } from "../../packages/browser/src/policy.ts";
import type { createRuntime } from "../../packages/browser/src/runtime.ts";
import { browserEndpoint } from "../../packages/browser/src/server.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import type { snapshots } from "../../packages/browser/src/state.ts";

vi.mock("../../packages/browser/src/sessions.ts", async (load) => {
  const actual = await load<typeof import("../../packages/browser/src/sessions.ts")>();
  return { ...actual, sessions: vi.fn(actual.sessions) };
});

type Pool = ReturnType<typeof sessions>;
type Tab = ToolTab | ViewerTab | WatchTab;

const start = 1_800_000_000_000;
const clock = vi.spyOn(Date, "now");
beforeEach(() => {
  clock.mockReturnValue(start);
});

const url = "https://example.com/";
const tenant = { organization: "org", snapshotKey: "a".repeat(64) };
const grantFor = (account: string) => {
  const grant = profileGrant(declaredGrant(tenant, "app_test", url + " watchers"), account);
  if (!grant) throw new Error("Missing grant");
  return grant;
};
const options: SessionOptions = {
  organization: tenant.organization,
  maxContexts: 8,
  tabMs: 60_000,
  watcherTarget: { origin: "https://executor.example" },
};

const fakePage = () => {
  const page = Object.assign(new EventEmitter(), {
    url: () => url,
    isClosed: () => false,
    mainFrame: () => undefined,
    addInitScript: async () => undefined,
    goto: async () => ({ ok: () => true }),
    context: () => ({ newCDPSession: async () => session }),
  });
  const session = Object.assign(new EventEmitter(), { send: async () => ({}) });
  return page as unknown as Page;
};
const fakeRuntime = () => {
  const release = vi.fn(async (_key: string, _saving: boolean) => "saved" as const);
  const runtime = {
    open: vi.fn(async () => ({ isClosed: () => false })),
    page: async () => fakePage(),
    release,
    forget: async () => undefined,
    close: async () => undefined,
  } as unknown as ReturnType<typeof createRuntime>;
  return { runtime, release };
};
const store = { settled: async () => undefined } as unknown as ReturnType<typeof snapshots>;

const watchTab = () => ({ kind: "watch", delivery: { close() {} } }) as unknown as Tab;
const toolTab = (parkedMs?: number) =>
  ({
    kind: "tool",
    reuse: { idle: parkedMs !== undefined, idleSince: start - (parkedMs ?? 0) },
    responses: { close() {} },
  }) as unknown as Tab;
const occupied = async (tabs: Tab[]) => {
  const { runtime, release } = fakeRuntime();
  const profiles = liveProfiles(runtime, store, options);
  for (const [index, tab] of tabs.entries()) {
    const profile = await profiles.acquire("profile-" + index, grantFor("acc_test"), tab.kind);
    profile.tab = tab;
  }
  const open = (kind: Tab["kind"]) =>
    profiles.lanes.run("new", () => profiles.acquire("new", grantFor("acc_test"), kind));
  return { profiles, release, open };
};
const eight = (tab: () => Tab) => Array.from({ length: 8 }, tab);

it("pauses only the newest watch for a ninth tool or viewer", async () => {
  for (const kind of ["tool", "viewer"] as const) {
    const { profiles, release, open } = await occupied(eight(watchTab));
    const busy = profiles.lanes.run("profile-7", () => new Promise<void>(() => undefined));
    void busy;
    await open(kind);
    expect(release.mock.calls).toEqual([["profile-6", true]]);
    expect(profiles.active.size).toBe(8);
  }
});

it("refuses a watch rather than pause another watch or a tab used within a minute", async () => {
  const watches = await occupied(eight(watchTab));
  await expect(watches.open("watch")).rejects.toThrow("Capacity");
  expect(watches.release).not.toHaveBeenCalled();

  const recent = await occupied([toolTab(10_000), ...eight(watchTab).slice(1)]);
  await expect(recent.open("watch")).rejects.toThrow("Capacity");
  expect(recent.release).not.toHaveBeenCalled();

  const parked = await occupied([toolTab(61_000), toolTab(90_000), ...eight(watchTab).slice(2)]);
  await parked.open("watch");
  expect(parked.release.mock.calls).toEqual([["profile-1", true]]);
});

it("closes the longest-parked tool tab before any watch and never one in use", async () => {
  const mixed = await occupied([toolTab(10), toolTab(10_000), ...eight(watchTab).slice(2)]);
  await mixed.open("tool");
  expect(mixed.release.mock.calls).toEqual([["profile-1", true]]);

  const used = await occupied(eight(() => toolTab()));
  await expect(used.open("tool")).rejects.toThrow("Capacity");
  expect(used.release).not.toHaveBeenCalled();
});

it("counts profiles that are opening, not requests that hold no browser", async () => {
  const { profiles, release, open } = await occupied(eight(() => toolTab()).slice(1));
  let finish!: () => void;
  const requests = ["a", "b", "c"].map((key) =>
    profiles.lanes.run(key, () => new Promise<void>((resolve) => (finish = resolve))),
  );
  await open("tool");
  expect(profiles.active.size).toBe(8);
  expect(release).not.toHaveBeenCalled();
  finish();
  void requests;
});

it("opens after pausing a profile whose save failed", async () => {
  const { profiles, release, open } = await occupied(eight(watchTab));
  release.mockRejectedValueOnce(new Error("Could not save browser profile"));
  await open("tool");
  expect(profiles.active.has("new")).toBe(true);
  expect(release).toHaveBeenCalledTimes(1);
});

it("resumes a paused watch with a gap once a tool leaves", async () => {
  const { runtime, release } = fakeRuntime();
  const pool = sessions(runtime, store, options);
  const accounts = Array.from({ length: 8 }, (_, index) => "acc_" + index);
  const batches: { account: string; gap: unknown }[] = [];
  let received = () => {};
  const delivered = (count: number) =>
    new Promise<void>((resolve) => {
      received = () => {
        if (batches.length === count) resolve();
      };
      received();
    });
  const deliver = async (endpoint: string, { body }: { body: string }) => {
    const subscription = new URL(endpoint).pathname.split("/").pop() ?? "";
    const account = subscription.replace("whk_", "acc_");
    const signals = await pool.invoke(grantFor(account), "browser_signals", {
      subscription,
      nonce: body,
    });
    batches.push({ account, gap: Reflect.get(signals, "gap") });
    received();
    return new Response(null, { status: 204 });
  };
  vi.stubGlobal("fetch", deliver);
  try {
    for (const account of accounts)
      await pool.invoke(grantFor(account), "browser_subscribe", {
        sources: { notifications: true },
        hook: { subscription: account.replace("acc_", "whk_"), key: "b".repeat(64) },
      });
    await delivered(8);
    const { tabId } = await pool.invoke(grantFor("acc_tool"), "browser_open_tab", { url });
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.calls[0]?.[1]).toBe(true);
    await pool.invoke(grantFor("acc_tool"), "browser_close_tab", { tabId });
    clock.mockReturnValue(start + 20_000);
    await delivered(9);
    expect(batches[8]).toEqual({ account: "acc_7", gap: true });
  } finally {
    vi.unstubAllGlobals();
    await pool.close();
  }
});

const post = (address: string, secret: string, organization: string, body: string) =>
  fetch(address, {
    method: "POST",
    body,
    headers: {
      authorization: "Bearer " + "t".repeat(43),
      "x-executor-browser-secret": secret,
      "x-executor-organization": organization,
      "x-executor-app-id": "app_test",
      "x-executor-browser-profile": "acc_test",
      "x-executor-browser-site": url,
      "x-executor-viewer-owner": "1".repeat(64),
      "x-executor-viewer-action": "input",
    },
  }).then(({ status }) => status);
const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" });

it("finishes closing an idle organization before opening its files again", async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), "executor-host-"));
  const closes: (() => void)[] = [];
  const pools = vi.mocked(sessions);
  const actual = pools.getMockImplementation();
  pools.mockClear().mockImplementation(
    () =>
      ({
        close: () => new Promise<void>((resolve) => closes.push(resolve)),
      }) as unknown as Pool,
  );
  const intervals = vi.spyOn(globalThis, "setInterval");
  try {
    const host = await startBrowserHost({
      executablePath: "/no/browser/may/start",
      stateDirectory,
      scope: { mode: "self-host", snapshotKey: "c".repeat(64) },
    });
    const call = (organization: string) =>
      post(host.settings.url, host.settings.secret, organization, initialize);
    const sweep = intervals.mock.calls.find(([, ms]) => ms === 60_000)?.[0];
    expect(await call("org_one")).toBe(200);
    clock.mockReturnValue(start + 960_000);
    sweep?.();
    expect(closes).toHaveLength(1);

    const waiting = [call("org_one"), call("org_one")];
    expect(await call("org_two")).toBe(200);
    expect(pools).toHaveBeenCalledTimes(2);
    closes[0]?.();
    expect(await Promise.all(waiting)).toEqual([200, 200]);
    expect(pools).toHaveBeenCalledTimes(3);

    clock.mockReturnValue(start + 1_920_000);
    sweep?.();
    expect(closes).toHaveLength(3);
    const order: string[] = [];
    const closing = host.close().then(() => order.push("host closed"));
    await expect(call("org_two")).rejects.toThrow();
    order.push("files released");
    for (const close of closes) close();
    await closing;
    expect(order).toEqual(["files released", "host closed"]);
  } finally {
    intervals.mockRestore();
    if (actual) pools.mockImplementation(actual);
    await rm(stateDirectory, { recursive: true, force: true });
  }
});

it("accepts larger tool calls than viewer input", async () => {
  const secret = "s".repeat(32);
  const pool = { view: async () => ({}) } as unknown as Pool;
  const server = browserEndpoint(
    secret,
    () => ({ tenant, pool, hostOrganization: tenant.organization }),
    async () => undefined,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    const send = (path: string, size: number) =>
      post(
        "http://127.0.0.1:" + address.port + path,
        secret,
        tenant.organization,
        initialize.padEnd(size),
      );
    expect(await send("/mcp", 1024 * 1024)).toBe(200);
    expect(await send("/mcp", 1024 * 1024 + 1)).toBe(400);
    expect(await send("/viewer", 128 * 1024)).toBe(200);
    expect(await send("/viewer", 128 * 1024 + 1)).toBe(400);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

it("reports once that the HTTP cache is off", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await keepHttpCache(fakePage());
    await keepHttpCache(fakePage());
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).not.toContain("example.com");
  } finally {
    log.mockRestore();
  }
});

it("replaces the features the installed Playwright turns off", async () => {
  const directory = await mkdtemp(join(tmpdir(), "executor-arguments-"));
  const executablePath = join(directory, "browser");
  try {
    await writeFile(
      executablePath,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "Chromium 148.0.0.0"; exit; fi
printf '%s\\n' "$@" > "${directory}/arguments"
`,
    );
    await chmod(executablePath, 0o700);
    await expect(
      startBrowse({ executablePath, directory, profiles: [], window: false, video: false }),
    ).rejects.toThrow();
    const passed = (await readFile(join(directory, "arguments"), "utf8")).split("\n");
    const features = passed.filter((argument) => argument.startsWith("--disable-features="));
    expect(features).toHaveLength(1);
    expect(features[0]).toContain("WebUIOmniboxPopup");
    expect(features[0]).not.toContain("DestroyProfileOnBrowserClose");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
