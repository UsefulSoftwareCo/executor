import { randomBytes } from "node:crypto";
import { on } from "node:events";
import { watch } from "node:fs";
import { mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { snapshots } from "../../packages/browser/src/state.ts";
import { cookie, url } from "./direct-site.ts";
import { workspace } from "./fixtures.ts";

const setup = async (maxContexts: number) => {
  const { executablePath, profileRoot } = await workspace("lifecycle");
  const runtime = createRuntime({ profileRoot, executablePath, maxContexts });
  return {
    profileRoot,
    runtime,
    store: snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex")),
    async close() {
      await runtime.close();
      await rm(profileRoot, { recursive: true, force: true });
    },
  };
};

const onlyFirstProfile = async (profileRoot: string) => {
  const [name = ""] = await readdir(profileRoot);
  const directory = join(profileRoot, name);
  const alone = async () => {
    const accounts = (await readdir(directory)).filter((entry) => entry.startsWith("account-"));
    return accounts.length === 1 && accounts[0] === "account-0";
  };
  const watcher = watch(directory);
  try {
    const changes = on(watcher, "change", { signal: AbortSignal.timeout(20_000) });
    if (await alone()) return;
    for await (const _change of changes) if (await alone()) return;
  } finally {
    watcher.close();
  }
};

it("keeps every profile slot after a failed open or save", async () => {
  const { profileRoot, runtime, store, close } = await setup(1);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const broken = { ...store, load: () => Promise.reject(new Error("Unreadable profile")) };
  try {
    await runtime.open("a", ["https://example.com"], store);
    for (const _attempt of Array.from({ length: 150 }))
      await expect(runtime.open("b", ["https://example.com"], broken)).rejects.toThrow(
        "Unreadable profile",
      );
    for (const _attempt of [1, 2, 3]) {
      const context = await runtime.open("b", ["https://example.com"], store);
      const page = await runtime.page("b");
      const failing = vi
        .spyOn(context, "newCDPSession")
        .mockRejectedValueOnce(new Error("cookie=private"));
      await expect(runtime.release("b", true)).rejects.toThrow("Could not save");
      failing.mockRestore();
      expect(page.isClosed()).toBe(true);
    }
    expect(log.mock.calls).toEqual(
      Array.from({ length: 3 }, () => ["Browser profile save failed (cookies): Error"]),
    );
    await onlyFirstProfile(profileRoot);
  } finally {
    log.mockRestore();
    await close();
  }
});

it("removes a closed profile's folder again when Chromium writes to it late", async () => {
  const { profileRoot, runtime, store, close } = await setup(1);
  try {
    await runtime.open("a", ["https://example.com"], store);
    await runtime.open("b", ["https://example.com"], store);
    const [directory = ""] = await readdir(profileRoot);
    const folder = join(profileRoot, directory, "account-1");
    expect(await readdir(folder)).toContain("Preferences");
    await runtime.release("b", false);
    await mkdir(join(folder, "Late"), { recursive: true });
    await onlyFirstProfile(profileRoot);
  } finally {
    await close();
  }
});

it("closes a tab that takes too long to open, so its profile can still be saved", async () => {
  const { runtime, store, close } = await setup(1);
  try {
    await runtime.open("a", ["https://example.com"], store);
    const context = await runtime.open("b", ["https://example.com"], store);
    await runtime.page("b");
    const opened = context.waitForEvent("page");
    const missed = vi.spyOn(context, "on").mockImplementationOnce(() => context);
    const refused = expect(runtime.page("b")).rejects.toThrow("Browser deadline exceeded");
    const closed = (await opened).waitForEvent("close", { timeout: 20_000 });
    await Promise.all([refused, closed]);
    missed.mockRestore();
    await runtime.page("b");
    expect(await runtime.release("b", true)).toBe("saved");
  } finally {
    await close();
  }
});

it("saves a profile whose unsaved files stay open and rests its name", async () => {
  const { profileRoot, runtime, store, close } = await setup(1);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const hold = async (folder: string) => {
    const [directory = ""] = await readdir(profileRoot);
    const names = await readdir(join(profileRoot, directory));
    const name = names.find((entry) => /^account-[1-9]/u.test(entry)) ?? "";
    await mkdir(join(profileRoot, directory, name, folder), { recursive: true });
    return { name, file: await open(join(profileRoot, directory, name, folder, "held"), "w") };
  };
  const names: string[] = [];
  try {
    await runtime.open("a", ["https://example.com"], store);
    for (const _attempt of [1, 2]) {
      await runtime.open("b", ["https://example.com"], store);
      const { name, file } = await hold("shared_proto_db");
      names.push(name);
      await runtime.release("b", true).finally(() => file.close());
    }
    expect(new Set(names).size).toBe(2);
    expect(log).not.toHaveBeenCalled();

    await runtime.open("b", ["https://example.com"], store);
    const { file } = await hold("Local Storage");
    await expect(runtime.release("b", true).finally(() => file.close())).rejects.toThrow(
      "Could not save",
    );
    expect(log.mock.calls).toEqual([["Browser profile save failed (files): Error"]]);
    await runtime.open("b", ["https://example.com"], store);
  } finally {
    log.mockRestore();
    await close();
  }
});

it("deletes expired cookies and saves emptied storage", async () => {
  const { runtime, store, close } = await setup(1);
  try {
    const context = await runtime.open("a", ["https://example.com"], store);
    await context.route(/.*/, (route) => route.fulfill({ contentType: "text/html", body: "ok" }));
    const page = await runtime.page("a");
    await page.goto(url);
    const host = cookie("host", "one", "example.com");
    const shared = cookie("shared", "one", ".example.com");
    const kept = cookie("kept", "one", ".example.com");
    await runtime.setCookies("a", [host, shared, kept]);
    const names = async () =>
      (await runtime.session("a"))?.cookies.map(({ name }) => name).toSorted();
    expect(await names()).toEqual(["host", "kept", "shared"]);
    await runtime.setCookies("a", [
      { ...host, expires: 1 },
      { ...shared, expires: 1 },
    ]);
    expect(await names()).toEqual(["kept"]);

    const origin = "https://example.com";
    const token = { name: "token", value: "stale" };
    await page.evaluate(() => localStorage.setItem("token", "stale"));
    expect(await runtime.storage("a")).toEqual([{ origin, localStorage: [token] }]);
    await page.evaluate(() => localStorage.clear());
    expect(await runtime.storage("a")).toEqual([{ origin, localStorage: [] }]);
    await page.evaluate(() => localStorage.setItem("token", "stale"));
    await runtime.storage("a");
    await page.evaluate(() => localStorage.setItem("large", "x".repeat(2 * 1024 * 1024)));
    expect(await runtime.storage("a")).toEqual([]);
  } finally {
    await close();
  }
});
