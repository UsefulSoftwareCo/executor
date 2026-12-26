import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import type { Page } from "playwright";
import { vi } from "vitest";
import { declaredGrant, profileGrant } from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { snapshots } from "../../packages/browser/src/state.ts";
import { reaches, workspace } from "./fixtures.ts";

const url = "https://example.com/";

it("saves a closed viewer, then keeps the site open for tools without its wider access", async () => {
  const { executablePath, profileRoot } = await workspace("warm");
  const snapshotKey = randomBytes(32).toString("hex");
  const grant = profileGrant(
    declaredGrant({ organization: "local", snapshotKey }, "app_warm", url),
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
  const runtime = createRuntime(options);
  const opened = vi.spyOn(runtime, "open");
  let warmed!: (page: Page) => void;
  const warm = new Promise<Page>((resolve) => {
    warmed = resolve;
  });
  const pages: Page[] = [];
  const paged = async (...args: Parameters<typeof runtime.page>) => {
    const page = await runtime.page(...args);
    pages.push(page);
    if (pages.length === 2) warmed(page);
    return page;
  };
  const pool = sessions(
    { ...runtime, page: paged },
    snapshots(join(profileRoot, "state"), snapshotKey),
    options,
  );
  const tool = async (args: object, run: (tabId: string) => Promise<unknown>) => {
    const { tabId } = await pool.invoke(grant, "browser_open_tab", { url, ...args });
    if (typeof tabId !== "string") throw new Error("Missing tab");
    const result = await run(tabId);
    await pool.invoke(grant, "browser_close_tab", { tabId, keepWarm: true });
    return result;
  };
  const marker = (tabId: string) =>
    pool.invoke(grant, "browser_eval", { tabId, expression: "localStorage.getItem('marker')" });
  const recorded = (tabId: string) =>
    pool.invoke(grant, "browser_action", { tabId, action: "network" });
  try {
    const { session } = await pool.view(grant, "owner", "open", { width: 800, height: 600 });
    const [viewer] = pages;
    if (!viewer) throw new Error("Missing viewer");
    await viewer.evaluate(() => localStorage.setItem("marker", "signed in"));
    expect(await pool.view(grant, "owner", "close", { session })).toEqual({ saved: true });
    expect(opened).toHaveBeenCalledTimes(1);

    const page = await warm;
    expect(opened.mock.calls[1]?.[3]).toBeUndefined();
    expect(await tool({}, marker)).toMatchObject({ value: "signed in" });
    expect(await reaches(page, "https://example.org/")).toBe(false);

    for (const _attempt of [1, 2])
      expect(await tool({ observeNetwork: true, fresh: true }, recorded)).toMatchObject({
        value: { requests: [expect.objectContaining({ step: 0, url, status: 200 })] },
      });
    await expect(tool({}, recorded)).rejects.toThrow("Network observation disabled");
    expect(opened).toHaveBeenCalledTimes(2);
    expect(pages).toHaveLength(2);
  } finally {
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
});
