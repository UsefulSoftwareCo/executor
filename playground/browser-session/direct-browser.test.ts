import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import {
  allowsDestination,
  declaredGrant,
  profileGrant,
  type Grant,
} from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { snapshots } from "../../packages/browser/src/state.ts";
import { scope, site, url } from "./direct-site.ts";

it("shares cookies with a browser that is already open", async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const web = await site(
    (_, response) =>
      response.writeHead(200, { "set-cookie": "from=request; Secure; Path=/" }).end("ok"),
    executablePath,
  );
  try {
    const { tabId } = await web.pool.invoke(web.grant, "browser_open_tab", { ...scope, url });
    const evaluate = (expression: string) =>
      web.pool.invoke(web.grant, "browser_eval", { ...scope, tabId, expression });
    await evaluate('document.cookie = "from=page; Secure; Path=/"');
    await web.call({ url });
    expect(web.seen[0]?.headers.cookie).toBe("from=page");
    expect(await evaluate("document.cookie")).toMatchObject({ value: "from=request" });
    await web.pool.invoke(web.grant, "browser_close_tab", { ...scope, tabId });
  } finally {
    await web.close();
  }
});

it("learns a site's requests, then sends them without its page", async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-learn-"));
  const tenant = { organization: "local", snapshotKey: randomBytes(32).toString("hex") };
  const start = "https://app.fixture-site.com/";
  const api = "https://api.fixture-site.com";
  const access = "eyJhbGciOiJub25lIn0.access";
  const csrf = "c5rf-0123456789abcdef";
  const grantFor = (declaration: string) => {
    const grant = profileGrant(declaredGrant(tenant, "app_learn", declaration), "acc_one");
    if (!grant) throw new Error("Missing grant");
    return grant;
  };
  let grant: Grant = grantFor(start);
  const options = {
    organization: "local",
    executablePath,
    profileRoot,
    maxContexts: 1,
    tabMs: 60000,
  };
  const runtime = createRuntime(options);
  const html = `<!doctype html><button id="open">Open</button><script src="https://cdn.other-site.com/app.js"></script><script>
    localStorage.setItem("auth", JSON.stringify({ user: { accessToken: "${access}" } }));
    document.cookie = "sid=cookie-value-0123456789; Secure";
    const call = (path, body) => fetch("${api}" + path, { method: "POST", credentials: "include",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Bearer " + JSON.parse(localStorage.auth).user.accessToken, ...(window.csrf ? { "x-csrf": window.csrf } : {}) },
      body: JSON.stringify(body) }).then((reply) => reply.json());
    call("/session", {}).then((reply) => { window.csrf = reply.csrfToken; }).catch(() => {});
    document.querySelector("#open").onclick = () => call("/projects", { filter: "open", limit: 50 })
      .then(() => document.body.appendChild(document.createElement("p")));
  </script>`;
  const pool = sessions(
    {
      ...runtime,
      open: async (...args) => {
        const context = await runtime.open(...args);
        await context.route(/.*/, (route) => {
          const target = new URL(route.request().url());
          if (!allowsDestination(grant.origins, target.origin)) return route.fallback();
          const headers = {
            "access-control-allow-origin": "https://app.fixture-site.com",
            "access-control-allow-credentials": "true",
            "access-control-allow-headers": "content-type,authorization,x-csrf",
          };
          if (route.request().method() === "OPTIONS")
            return route.fulfill({ status: 204, headers });
          if (target.pathname === "/session")
            return route.fulfill({ headers, json: { csrfToken: csrf } });
          if (target.pathname === "/projects")
            return route.fulfill({
              headers,
              json: { projects: Array.from({ length: 30 }, (_, id) => ({ id, name: "P" + id })) },
            });
          return route.fulfill({ contentType: "text/html", body: html });
        });
        return context;
      },
    },
    snapshots(join(profileRoot, "state"), tenant.snapshotKey),
    options,
  );
  const learn = async () => {
    const { tabId } = await pool.invoke(grant, "browser_open_tab", {
      ...scope,
      url: start,
      observeNetwork: true,
    });
    const act = (args: object) =>
      pool.invoke(grant, "browser_action", { ...scope, tabId, ...args });
    const first = await act({ action: "network" });
    await act({
      action: "steps",
      steps: [
        { action: "click", selector: "#open" },
        { action: "wait", selector: "p" },
      ],
    });
    const second = await act({ action: "network" });
    await pool.invoke(grant, "browser_close_tab", { ...scope, tabId });
    return { first, second };
  };
  try {
    const before = await learn();
    expect(before.first).toMatchObject({
      value: {
        requests: [expect.objectContaining({ step: 0, url: start, status: 200 })],
        blockedHosts: [
          { host: "https://cdn.other-site.com", kinds: ["script"] },
          { host: api, kinds: ["fetch"] },
        ],
      },
    });
    grant = grantFor(start + " " + api);
    const { second } = await learn();
    expect(second).toMatchObject({
      value: {
        requests: expect.arrayContaining([
          expect.objectContaining({
            step: 1,
            method: "POST",
            url: api + "/projects",
            json: { filter: "open", limit: 50 },
            headers: {
              authorization: expect.stringMatching(/^Bearer <credential-\d>$/u),
              "content-type": "application/x-www-form-urlencoded",
              "x-csrf": expect.stringMatching(/^<credential-\d>$/u),
            },
            response: {
              projects: [{ id: 0, name: "P0" }, { id: 1, name: "P1" }, "…28 more"],
            },
          }),
        ]),
        credentials: [
          { sources: expect.arrayContaining(["localStorage key auth: user.accessToken"]) },
          { sources: [`response of POST ${api}/session: csrfToken`] },
        ],
      },
    });
    const recorded = JSON.stringify(second);
    for (const value of [access, csrf, "cookie-value-0123456789"])
      expect(recorded).not.toContain(value);
    const saved = await pool.storage(grant, { ...scope, key: "auth" });
    expect(JSON.parse(saved.value ?? "").user.accessToken).toBe(access);
    expect(await pool.storage(grant, { ...scope, key: "missing" })).toMatchObject({ saved: true });
  } finally {
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
});
