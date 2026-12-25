import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { declaredGrant, profileGrant } from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { snapshots } from "../../packages/browser/src/state.ts";

const url = "https://app.fixture-site.com/";
const html = `<!doctype html><title>Author API</title>
  <input id="name"><input id="password" type="password"><input id="locked" disabled>
  <label id="label" for="password">Password</label><p id="text">Text</p>`;

it("loads a parked page again only when asked, and refuses a fill only for its field", async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-author-"));
  const snapshotKey = randomBytes(32).toString("hex");
  const site = declaredGrant({ organization: "local", snapshotKey }, "app_author", url);
  const grant = profileGrant(site, "acc_one");
  if (!grant) throw new Error("Missing grant");
  const options = {
    organization: "local",
    executablePath,
    profileRoot,
    maxContexts: 1,
    tabMs: 60000,
  };
  const runtime = createRuntime(options);
  let loads = 0;
  let pages = 0;
  const pool = sessions(
    {
      ...runtime,
      page: async (...args) => {
        pages++;
        const page = await runtime.page(...args);
        await page.route(url + "**", (route) => {
          loads++;
          return route.fulfill({ contentType: "text/html", body: html });
        });
        return page;
      },
    },
    snapshots(join(profileRoot, "state"), snapshotKey),
    options,
  );
  const open = async (args: object = {}) =>
    (await pool.invoke(grant, "browser_open_tab", { url, ...args }))?.tabId;
  const draft = async (tabId: string | undefined, expression = "window.draft ?? null") => {
    const reply = await pool.invoke(grant, "browser_eval", { tabId, expression });
    return "value" in reply ? reply.value : undefined;
  };
  const park = (tabId: string | undefined) =>
    pool.invoke(grant, "browser_close_tab", { tabId, keepWarm: true });
  try {
    const first = await open();
    await draft(first, "window.draft = 'unsent'");
    await park(first);
    const resumed = await open();
    expect([await draft(resumed), loads]).toEqual(["unsent", 1]);
    await park(resumed);
    const fresh = await open({ fresh: true });
    expect([await draft(fresh), loads]).toEqual([null, 2]);
    await draft(fresh, "window.draft = 'again'");
    await park(fresh);
    const last = await open();
    expect([await draft(last), loads, pages]).toEqual(["again", 2, 1]);

    const fill = (selector: string) =>
      pool.invoke(grant, "browser_action", {
        tabId: last,
        action: "steps",
        steps: [{ action: "fill", selector, text: "Ada" }],
      });
    expect(await fill("#name")).toMatchObject({ value: {} });
    for (const selector of ["#password", "#label", "#text"])
      expect(await fill(selector)).toMatchObject({ value: { failed: 0, refused: true } });
    for (const selector of ["#missing", "#locked"])
      expect(await fill(selector)).toMatchObject({ value: { failed: 0, refused: false } });
    await park(last);
  } finally {
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
});
