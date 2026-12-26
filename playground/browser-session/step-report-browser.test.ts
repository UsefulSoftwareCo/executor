import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { declaredGrant, profileGrant } from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { snapshots } from "../../packages/browser/src/state.ts";
import { workspace } from "./fixtures.ts";

const url = "https://app.fixture-site.com/";
const html = `<!doctype html><title>Steps</title>
  <style>#covered { position: relative } #cover { position: absolute; inset: 0 }</style>
  <button id="save" class="btn saveDraft">Save</button>
  <button class="btn">Cancel</button>
  <button id="off" disabled>Off</button>
  <button id="gone" style="display: none">Gone</button>
  <div id="covered"><button id="under">Under</button><div id="cover"></div></div>
  <input id="secret" value="typed-secret">
  <button id="load">Load</button><p id="status">Empty</p>
  <button id="next">Next</button>
  <button aria-label="Title">T</button>
  <x-shadow class="odd"></x-shadow>
  <button id="busy">Busy</button>
  <button id="many">Many</button><div id="list"></div>
  <script>
    const long = document.createElement("x-" + "a".repeat(5000));
    long.className = "odd";
    document.body.append(long);
    const shadow = document.querySelector("x-shadow").attachShadow({ mode: "open" });
    shadow.innerHTML = '<button class="odd">Inside</button>';
    document.querySelector("#busy").onclick = () => {
      setInterval(() => document.body.toggleAttribute("data-tick"), 50);
    };
    document.querySelector("#many").onclick = () => {
      for (let i = 0; i < 300; i++) document.querySelector("#list").append(document.createElement("p"));
      document.querySelector("#list").after(Object.assign(document.createElement("h2"), { textContent: "Last" }));
    };
    document.querySelector("#load").onclick = async () => {
      const { name } = await (await fetch("/item")).json();
      document.querySelector("#status").textContent = name;
      document.querySelector("#save").before(document.createElement("p"));
    };
    document.querySelector("#next").onclick = () => { location.href = "/next?token=private"; };
  </script>`;

const setup = async () => {
  const { executablePath, profileRoot } = await workspace("steps");
  const snapshotKey = randomBytes(32).toString("hex");
  const site = declaredGrant({ organization: "local", snapshotKey }, "app_steps", url);
  const grant = profileGrant(site, "acc_one");
  if (!grant) throw new Error("Missing grant");
  const options = { organization: "local", executablePath, profileRoot, maxContexts: 1 };
  const runtime = createRuntime(options);
  const pool = sessions(
    {
      ...runtime,
      page: async (...args) => {
        const page = await runtime.page(...args);
        await page.route(url + "**", async (route) => {
          const { pathname } = new URL(route.request().url());
          if (pathname === "/item") {
            await page.evaluate("new Promise((done) => setTimeout(done, 700))");
            return route.fulfill({ json: { name: "Loaded" } });
          }
          const body = pathname === "/next" ? "<title>Next</title><h1>Arrived</h1>" : html;
          return route.fulfill({ contentType: "text/html", body });
        });
        return page;
      },
    },
    snapshots(join(profileRoot, "state"), snapshotKey),
    { ...options, tabMs: 60000 },
  );
  const opened = await pool.invoke(grant, "browser_open_tab", { url });
  const steps = async (list: object[], args: object = {}) => {
    const reply = await pool.invoke(grant, "browser_action", {
      tabId: opened?.tabId,
      action: "steps",
      steps: list,
      ...args,
    });
    return "value" in reply ? reply.value : undefined;
  };
  return {
    steps,
    async close() {
      await pool.close();
      await rm(profileRoot, { recursive: true, force: true });
    },
  };
};

it("says why a step could not use its selector and what it may have meant", async () => {
  const { steps, close } = await setup();
  const click = (selector: string) => steps([{ action: "click", selector }]);
  const because = (cause: string, matches: number, names: string[]) => ({
    failed: 0,
    refused: false,
    problem: { cause, matches, closest: names.map((name) => expect.objectContaining({ name })) },
  });
  try {
    expect(await click('button[aria-label="Save changes"]')).toEqual(because("none", 0, ["Save"]));
    expect(await click(".cancelButton")).toEqual(because("none", 0, ["Cancel"]));
    expect(await click(".avatar")).toEqual(because("none", 0, []));
    expect(await click(":root > :nth-child(9)")).toEqual(because("none", 0, []));
    expect(await click('[aria-label="Title"] b')).toEqual(because("none", 0, ["Title"]));
    const odd = (role: string) => ({ role, name: "", selector: expect.any(String) });
    expect(await click(".odd")).toEqual({
      ...because("several", 3, []),
      problem: {
        cause: "several",
        matches: 3,
        closest: [odd("x-shadow"), odd("x-" + "a".repeat(62))],
      },
    });
    expect(await click(".btn")).toEqual(because("several", 2, ["Save", "Cancel"]));
    expect(await click("#gone")).toEqual(because("hidden", 1, []));
    expect(await click("#off")).toEqual(because("disabled", 1, []));
    expect(await click("#under")).toEqual(because("blocked", 1, []));
    expect(await click("[")).toEqual({ failed: 0, refused: false });
  } finally {
    await close();
  }
});

it("compares large pages and keeps enough time for every step on a page that never settles", async () => {
  const { steps, close } = await setup();
  try {
    const wait = { action: "scroll", deltaY: 1 };
    const result = await steps(
      [
        { action: "click", selector: "#many" },
        { action: "click", selector: "#busy" },
        { action: "click", selector: "#many" },
        ...Array.from({ length: 12 }, () => wait),
        { action: "click", selector: "#missing" },
      ],
      { changes: true },
    );
    expect(result).toEqual({
      failed: 15,
      refused: false,
      problem: { cause: "none", matches: 0, closest: [] },
      changes: Array.from({ length: 15 }, () => expect.anything()),
    });
    const { changes } = result as { changes: { added: object[]; removed: object[] }[] };
    expect(changes[0]?.removed).toEqual([]);
    expect(changes[0]?.added).toHaveLength(60);
    expect(changes[3]).toEqual({ added: [], removed: [], truncated: false });
  } finally {
    await close();
  }
});

it("returns only what each step changed, after its requests finish", async () => {
  const { steps, close } = await setup();
  try {
    const result = await steps(
      [
        { action: "fill", selector: "#secret", text: "other-secret" },
        { action: "click", selector: "#load" },
        { action: "click", selector: "#next" },
      ],
      { changes: true },
    );
    const status = { role: "paragraph", name: "Loaded" };
    expect(result).toEqual({
      changes: [
        { added: [], removed: [], truncated: false },
        {
          added: [
            expect.objectContaining({ role: "paragraph", name: "" }),
            expect.objectContaining(status),
          ],
          removed: [{ role: "paragraph", name: "Empty" }],
          truncated: false,
        },
        {
          url: url + "next",
          added: [expect.objectContaining({ role: "heading", name: "Arrived" })],
          removed: expect.arrayContaining([status, { role: "button", name: "Save" }]),
          truncated: false,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/secret|private/u);
  } finally {
    await close();
  }
});
