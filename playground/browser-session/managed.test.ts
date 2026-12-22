import {
  packets,
  videoType,
} from "../../packages/ui/src/implementation/dashboard/browser-video.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { Effect } from "effect";
import {
  allowsOrigin,
  allowsDestination,
  publicSignIn,
  toolOrigins,
  declaredGrant,
  profileGrant,
  validateTenant,
  type Grant,
} from "../../packages/browser/src/policy.ts";
import { startBrowserHost } from "../../packages/browser/src/host.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { browserServer } from "../../packages/browser/src/server.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { digest, snapshots } from "../../packages/browser/src/state.ts";

it("uses a single web allowlist without granting tools third-party page access", () => {
  const tenant = {
    automatic: true,
    organization: "local",
    snapshotKey: "a".repeat(64),
    grants: [],
  };
  const site = "https://login.example.org/";
  const grant = declaredGrant(
    {
      ...tenant,
      resources: [
        {
          app: "app_web",
          url: site,
          hosts: [
            "https://www.example.org",
            "https://id.example.net",
            "https://*.cdn.example.org",
            "https://*.example-cdn.org",
          ],
        },
      ],
    },
    "app_web",
    site,
  );
  expect(toolOrigins(grant)).toEqual(["https://login.example.org"]);
  expect(allowsOrigin(grant.origins, "https://img.example-cdn.org")).toBe(true);
  expect(allowsOrigin(grant.origins, "https://id.example.net")).toBe(true);
  expect(allowsOrigin(grant.origins, "https://img.cdn.example.org")).toBe(true);
  for (const url of [
    "https://cdn.example.org",
    "https://a.b.cdn.example.org",
    "https://a.cdn.example.org.evil.test",
    "https://a.cdn.example.org:444",
    "https://user@a.cdn.example.org",
    "http://a.cdn.example.org",
  ]) {
    expect(allowsOrigin(grant.origins, url)).toBe(false);
  }
  for (const invalid of [
    "https://*.co.uk",
    "https://*.github.io",
    "https://a.*.example.org",
    "image:https://*.cdn.example.org",
  ]) {
    expect(() => declaredGrant(tenant, "app_web", site + " " + invalid)).toThrow();
  }
  expect(() => declaredGrant(tenant, "app_web", "https://*.example.org/")).toThrow();
});

it("keeps public sign-in outside serialized site permissions", () => {
  expect(allowsDestination(publicSignIn, "https://login.example.net")).toBe(true);
  expect(allowsDestination(["https://app.example.org"], "https://login.example.net")).toBe(false);
  for (const origin of [
    "http://example.org",
    "https://localhost",
    "https://example.local",
    "https://127.0.0.1",
    "https://[::1]",
    "https://169.254.169.254",
    "https://metadata.google.internal",
    "https://foo.localhost",
    "https://app.example.org:8443",
    "https://user@example.org",
  ])
    expect(allowsDestination(publicSignIn, origin)).toBe(false);
});

it("saves the local viewer profile but not its public network access", async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-signin-"));
  const tenant = {
    automatic: true,
    organization: "local",
    snapshotKey: randomBytes(32).toString("hex"),
    grants: [],
  };
  const grant = declaredGrant(tenant, "app_signin", "https://example.com/");
  const options = {
    organization: tenant.organization,
    executablePath,
    profileRoot,
    maxContexts: 1,
    tabMs: 30000,
    publicViewer: true,
  };
  const runtime = createRuntime(options);
  const page = vi.spyOn(runtime, "page");
  const pool = sessions(
    runtime,
    snapshots(join(profileRoot, "state"), tenant.snapshotKey),
    options,
  );
  const scope = { identity: "managed", target: "headless" };
  const open = (url: string) => pool.invoke(grant, "browser_open_tab", { ...scope, url });
  try {
    const size = { width: 970, height: 632 };
    const view = await pool.view(grant, "owner", "open", size);
    if (!("session" in view) || !view.session) throw new Error("Missing session");
    const session = view.session;
    await expect(open("https://example.com/")).rejects.toThrow("Denied");
    const viewer = await page.mock.results[0]!.value;
    await viewer.evaluate(() => localStorage.setItem("profile-marker", "saved"));
    await viewer.goto("https://example.org/");
    expect(await pool.view(grant, "owner", "frame", { ...size, session })).toMatchObject({
      url: "https://example.org",
    });
    await expect(pool.view(grant, "owner", "close", { session })).resolves.toMatchObject({
      saved: true,
    });
    await expect(open("https://example.org/")).rejects.toThrow("Denied");
    const tab = await open("https://example.com/");
    const agent = await page.mock.results[1]!.value;
    expect(await agent.evaluate(() => localStorage.getItem("profile-marker"))).toBe("saved");
    expect(
      await agent.evaluate(() =>
        fetch("https://example.org/", { mode: "no-cors" }).then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(false);
    await pool.invoke(grant, "browser_close_tab", { ...scope, tabId: tab.tabId });
  } finally {
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
});

const run = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-managed-"));
  const root = join(profileRoot, "state");
  const secret = randomBytes(32).toString("hex");
  const token = randomBytes(32).toString("base64url");
  const grant = {
    app: "app_first",
    identity: "user",
    url: "https://example.com/",
    tokenHash: digest(token),
    origins: ["https://example.com"] as const,
    expiresAt: Number.MAX_SAFE_INTEGER,
  };
  const tenant = {
    automatic: true,
    organization: randomUUID(),
    snapshotKey: randomBytes(32).toString("hex"),
    grants: [
      grant,
      {
        ...grant,
        app: "app_expired",
        sharedProfiles: true,
        tokenHash: digest(randomUUID()),
        expiresAt: 0,
      },
    ] as const,
  };
  const options = {
    organization: tenant.organization,
    executablePath,
    profileRoot,
    maxContexts: 3,
    tabMs: 30000,
  };
  const store = snapshots(root, tenant.snapshotKey);
  const start = () => sessions(createRuntime(options), store, options);
  let pool = start();
  const server = browserServer(secret, tenant, pool);
  const invoke = (name: string, args: Record<string, unknown>, scope: Grant = grant) =>
    pool.invoke(scope, "browser_" + name, { identity: "managed", target: "headless", ...args });
  const open = async (scope: Grant = grant) =>
    (await invoke("open_tab", { url: "https://example.com/" }, scope)).tabId;
  const read = async (tabId: string, scope: Grant = grant) => {
    const result = await invoke(
      "eval",
      { tabId, expression: '[document.cookie,localStorage.getItem("marker")]' },
      scope,
    );
    if (!("value" in result)) throw new Error("No page result");
    return result.value;
  };
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    const wrong = await fetch("http://127.0.0.1:" + address.port + "/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "x-executor-app-id": "app_other",
        "x-executor-browser-secret": secret,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(wrong.status).toBe(403);
    const viewer = (app: string) =>
      fetch("http://127.0.0.1:" + address.port + "/viewer", {
        method: "POST",
        headers: {
          "x-executor-app-id": app,
          "x-executor-browser-secret": secret,
          "x-executor-viewer-owner": "0".repeat(64),
          "x-executor-viewer-action": "open",
          "x-executor-browser-profile": "acc_first",
        },
        body: "{}",
      });
    expect((await viewer("app_expired")).status).toBe(410);
    expect((await viewer("app_missing")).status).toBe(404);
    const declaration = "https://example.com/";
    const request = (organization: string, profile?: string) =>
      fetch("http://127.0.0.1:" + address.port + "/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "x-executor-app-id": "app_new",
          "x-executor-browser-secret": secret,
          "x-executor-organization": organization,
          "x-executor-browser-site": declaration,
          ...(profile ? { "x-executor-browser-profile": profile } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
    expect((await request("other", "acc_first")).status).toBe(403);
    expect((await request(tenant.organization)).status).toBe(403);
    expect((await request(tenant.organization, "acc_first")).status).toBe(200);
    expect(() => declaredGrant(tenant, grant.app, declaration)).toThrow();
    expect(() => declaredGrant({ ...tenant, automatic: false }, "app_new", declaration)).toThrow();
    for (const invalid of [
      "http://example.com/",
      "https://127.0.0.1/",
      "https://u@example.com/",
      "https://example.com:8443/",
    ])
      expect(() => declaredGrant(tenant, "app_new", invalid)).toThrow();
    expect(() =>
      declaredGrant(tenant, "app_new", "https://example.com/ https://cdn.example.com"),
    ).toThrow();
    await expect(invoke("open_tab", { url: "https://example.org/" })).rejects.toThrow("Denied");
    await expect(open({ ...grant, expiresAt: 0 })).rejects.toThrow("Unavailable");
    const tabId = await open();
    const marker = randomUUID();
    await invoke("eval", {
      tabId,
      expression: `document.cookie="probe=${marker}";localStorage.setItem("marker","${marker}");document.body.innerHTML='<input><button>go</button><button>next</button>'`,
    });
    await invoke("action", { tabId, action: "wait", selector: "button" });
    await invoke("action", { tabId, action: "fill", selector: "input", text: marker });
    await invoke("action", { tabId, action: "click", selector: "button:first-of-type" });
    const other = { ...grant, app: "app_other" };
    await expect(read(tabId, other)).rejects.toThrow("Unknown tab");
    const warmOptions = { url: grant.url };
    const firstLease = (await invoke("open_tab", warmOptions, other)).tabId;
    await invoke(
      "eval",
      {
        tabId: firstLease,
        expression: "history.replaceState(null,'','/inbox');window.warmMarker=42",
      },
      other,
    );
    expect(await invoke("close_tab", { tabId: firstLease, keepWarm: true }, other)).toMatchObject({
      session: "pending",
    });
    await expect(read(firstLease, other)).rejects.toThrow("Unknown tab");
    const nextLease = (await invoke("open_tab", warmOptions, other)).tabId;
    expect(nextLease).not.toBe(firstLease);
    await expect(read(firstLease, other)).rejects.toThrow("Unknown tab");
    const markerOn = (tabId: string) =>
      invoke("eval", { tabId, expression: "window.warmMarker ?? null" }, other);
    expect(await markerOn(nextLease)).toMatchObject({ value: 42 });
    const expiredLease = async () => {
      const now = vi.getRealSystemTime();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      try {
        await invoke("close_tab", { tabId: nextLease, keepWarm: true }, other);
        clock.mockReturnValue(now + 900_001);
        return (await invoke("open_tab", warmOptions, other)).tabId;
      } finally {
        clock.mockRestore();
      }
    };
    await invoke("close_tab", { tabId });
    const afterExpiry = await expiredLease();
    expect(await markerOn(afterExpiry)).toMatchObject({ value: null });
    await invoke("eval", { tabId: afterExpiry, expression: "window.warmMarker = 42" }, other);
    await invoke("close_tab", { tabId: afterExpiry }, other);
    const second = await open(other);
    expect(await markerOn(second)).toMatchObject({ value: null });
    expect(await read(second, other)).toEqual(["", null]);
    await pool.close();
    const id = digest(
      JSON.stringify([tenant.organization, grant.app, grant.identity, grant.origins]),
    );
    expect(await readdir(root)).toContain(id);
    const encrypted = await readFile(join(root, id));
    expect(encrypted.includes(marker)).toBe(false);
    pool = start();
    const owner = randomUUID();
    const view = await pool.view(grant, owner, "open", { width: 970, height: 632 });
    if (!("session" in view) || !view.session) throw new Error("No interactive session");
    await expect(pool.view(grant, randomUUID(), "open", {})).rejects.toThrow("Denied");
    const resumed = await pool.view(grant, owner, "open", {});
    if (!("session" in resumed) || !resumed.session) throw new Error("No resumed session");
    const session = resumed.session;
    expect(session).not.toBe(view.session);
    for (const action of ["frame", "input", "close"])
      await expect(pool.view(grant, owner, action, { session: view.session })).rejects.toThrow(
        "Unknown tab",
      );
    await expect(pool.view(grant, randomUUID(), "frame", { session })).rejects.toThrow(
      "Unknown tab",
    );
    await expect(read(session)).rejects.toThrow("Unknown tab");
    await expect(open()).rejects.toThrow("Denied");
    const frame = await pool.view(grant, owner, "frame", { session, width: 970, height: 632 });
    if (!("image" in frame) || !frame.image) throw new Error("Missing frame");
    expect(frame).toMatchObject({ width: 970, height: 632 });
    expect(
      await pool.view(grant, owner, "frame", { session, width: 3840, height: 2160 }),
    ).toMatchObject({ width: 1920, height: 1080 });
    expect(frame.image.startsWith("/9j/")).toBe(true);
    await pool.view(grant, owner, "input", {
      session,
      event: { type: "scroll", x: 80, y: 40, deltaX: 0, deltaY: 90 },
    });
    await expect(
      pool.view(grant, owner, "input", {
        session,
        event: { type: "eval", expression: "document.cookie" },
      }),
    ).rejects.toThrow("Invalid input");
    await pool.view(grant, owner, "close", { session });
    const reassigned = { ...grant, viewerUser: "another_user" };
    const isolated = await open(reassigned);
    expect(await read(isolated, reassigned)).toEqual(["", null]);
    await invoke("close_tab", { tabId: isolated }, reassigned);
    const site = { ...grant, sharedProfiles: true };
    validateTenant({ ...tenant, grants: [site] });
    expect(() =>
      validateTenant({ ...tenant, grants: [{ ...site, viewerUser: "user" }] }),
    ).toThrow();
    expect(profileGrant(site, undefined)).toBeUndefined();
    expect(profileGrant(grant, "acc_first")).toBeUndefined();
    const first = profileGrant(site, "acc_first");
    const secondProfile = profileGrant(site, "acc_second");
    if (!first || !secondProfile) throw new Error("Profiles missing");
    const firstTab = await open(first);
    const secondTab = await open(secondProfile);
    expect(await read(firstTab, first)).toEqual(["", null]);
    await invoke(
      "eval",
      {
        tabId: firstTab,
        expression: `document.cookie="probe=${marker}";localStorage.setItem("marker","${marker}")`,
      },
      first,
    );
    expect(await read(secondTab, secondProfile)).toEqual(["", null]);
    await expect(read(firstTab, secondProfile)).rejects.toThrow("Unknown tab");
    await invoke(
      "eval",
      { tabId: secondTab, expression: 'localStorage.setItem("marker","second")' },
      secondProfile,
    );
    await invoke("close_tab", { tabId: firstTab }, first);
    const warm = await open(first);
    expect(await read(warm, first)).toEqual(["probe=" + marker, marker]);
    expect(await read(secondTab, secondProfile)).toEqual(["", "second"]);
    await invoke("close_tab", { tabId: warm }, first);
    await invoke("close_tab", { tabId: secondTab }, secondProfile);
    await pool.close();
    pool = start();
    const again = await open(secondProfile);
    expect(await read(again, secondProfile)).toEqual(["", "second"]);
    const restored = await open(first);
    expect(await read(restored, first)).toEqual(["probe=" + marker, marker]);
    await pool.erase("acc_first");
    await expect(read(restored, first)).rejects.toThrow();
    expect(await read(again, secondProfile)).toEqual(["", "second"]);
    await pool.close();
    pool = start();
    await expect(open(first)).rejects.toThrow();
    await writeFile(join(root, id), encrypted.subarray(1));
    await expect(open()).rejects.toThrow();
  } finally {
    server.close();
    server.closeAllConnections();
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};

it.effect("isolates app tabs and restores only authenticated snapshots after restart", () =>
  Effect.promise(run),
);

const exercisePrimitives = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-site-"));
  const origin = "https://fixture.example";
  const grant = {
    app: "app_tools",
    url: origin + "/",
    identity: "profile",
    tokenHash: digest(randomUUID()),
    origins: [origin] as const,
    expiresAt: Number.MAX_SAFE_INTEGER,
  };
  const options = {
    organization: "isolated",
    executablePath,
    profileRoot,
    maxContexts: 1,
    tabMs: 60000,
  };
  const runtime = createRuntime(options);
  let closePage: (() => Promise<void>) | undefined;
  const fixture = `<!doctype html><title>Tools</title>
    <label for="pwd" id="password-label"><span>Sign in</span></label>
    <input id="pwd" type="password" value="not-in-the-snapshot">
    <label id="code-label">Code<input autocomplete="one-time-code"></label>
    <input id="payment" autocomplete="cc-number">
    <input id="query" type="search"><input id="secret" name="token">
    <input id="upload" type="file">
    <select id="choices"><option value="one">One</option><option value="two">Two</option></select>
    <button id="go" onclick="this.textContent='Done'">Go</button>
    <a download="file.txt" href="/file">Download</a>
    <script>
    document.cookie="test=fixture; Secure";
    fetch("/items");
    for(const input of document.querySelectorAll("#query,#secret"))input.onkeydown=async event=>{
      if(event.key!=="Enter")return;
      await Promise.all([
        fetch("/search?q="+encodeURIComponent(input.value)),
        fetch("/search",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({count:2,password:"supersecret"})})
      ]);
      document.body.appendChild(document.createElement("div")).id="loaded";
    };
    document.modelContext.registerTool({
      name:"echo", description:"Return a test value.",
      inputSchema:{type:"object",properties:{text:{type:"string"}}},
      execute:async ({text})=>({content:[{type:"text",text}]})
    });
    </script>`;
  const pool = sessions(
    {
      ...runtime,
      open: async (...args) => {
        const context = await runtime.open(...args);
        context.on("page", (page) => {
          closePage = () => page.close();
        });
        await context.route(/.*/, async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          if (url.pathname === "/results")
            return route.fulfill({ json: { title: "x".repeat(33000) } });
          if (url.pathname === "/lookup")
            return route.fulfill({
              json: { data: { items: [{ data: { items: [{ count: 1 }] } }] } },
            });
          if (url.pathname === "/items") return route.fulfill({ json: [] });
          if (url.pathname === "/search")
            return route.fulfill({
              json: {
                items: [
                  {
                    title: url.searchParams.get("q") ?? "unsafeTitle",
                    price: 12,
                    token: "supersecret",
                    "private-key": { count: 555 },
                  },
                ],
              },
            });
          if (url.pathname === "/file")
            return route.fulfill({ contentType: "text/plain", body: "hello" });
          if (url.pathname === "/api/12345")
            return route.fulfill({
              json: {
                signedIn: (await request.headerValue("cookie")) === "test=fixture",
                method: request.method(),
              },
            });
          if (url.pathname === "/redirect")
            return route.fulfill({ status: 302, headers: { location: origin + "/file" } });
          return route.fulfill({ contentType: "text/html", body: fixture });
        });
        return context;
      },
    },
    snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex")),
    options,
  );
  const scope = { identity: "managed", target: "headless" };
  try {
    const { tabId } = await pool.invoke(grant, "browser_open_tab", {
      ...scope,
      url: origin + "/",
      observeNetwork: true,
    });
    const act = async (action: string, args: Record<string, unknown> = {}) => {
      const response = await pool.invoke(grant, "browser_action", {
        ...scope,
        tabId,
        action,
        ...args,
      });
      if (!("value" in response)) throw new Error("Missing browser result");
      return response.value;
    };
    const snapshot = JSON.stringify(await act("snapshot"));
    expect(snapshot).toContain("Go");
    expect(snapshot).not.toContain("not-in-the-snapshot");
    for (const selector of ["#password-label", "#password-label span", "#code-label", "#payment"]) {
      expect(
        await act("steps", { steps: [{ action: "fill", selector, text: "refused" }] }),
      ).toEqual({ failed: 0, refused: true });
    }
    expect(
      await pool.invoke(grant, "browser_eval", {
        ...scope,
        tabId,
        expression:
          'Array.from(document.querySelectorAll("#pwd,#code-label input,#payment"), input => input.value)',
      }),
    ).toMatchObject({ value: ["not-in-the-snapshot", "", ""] });
    expect(await act("screenshot")).toMatchObject({
      mimeType: "image/jpeg",
      base64: expect.stringMatching(/^\/9j/u),
    });
    await expect(
      act("steps", { steps: [{ action: "click", selector: "#go" }, { action: "fetch" }] }),
    ).rejects.toThrow();
    expect(JSON.stringify(await act("snapshot"))).toContain("Go");
    expect(
      await act("steps", {
        steps: [
          { action: "wait", selector: "#go" },
          { action: "hover", selector: "#go" },
          { action: "click", selector: "#go" },
        ],
      }),
    ).toEqual({});
    expect(JSON.stringify(await act("snapshot"))).toContain("Done");
    expect(await act("select", { selector: "#choices", value: "two" })).toBe(true);
    expect(await act("hover", { selector: "#go" })).toBe(true);
    expect(await act("press", { selector: "#go", key: "Enter" })).toBe(true);
    expect(JSON.stringify(await act("snapshot"))).toContain("Done");
    expect(await act("scroll", { deltaY: 40 })).toBe(true);
    const file = { name: "file.txt", mimeType: "text/plain", base64: "aGVsbG8=" };
    expect(await act("upload", { selector: "#upload", ...file })).toBe(true);
    await expect(
      act("upload", { selector: "#upload", ...file, name: "../file" }),
    ).rejects.toThrow();
    expect(await act("download", { selector: "a" })).toEqual(file);
    expect(await act("webmcp-list")).toMatchObject({ supported: true, tools: [{ name: "echo" }] });
    expect(await act("webmcp-call", { name: "echo", arguments: { text: "result" } })).toEqual({
      content: [{ type: "text", text: "result" }],
    });
    await expect(act("webmcp-call", { name: "missing", arguments: {} })).rejects.toThrow();
    expect(
      await act("fetch", {
        path: "/api/12345?q=hidden-value",
        method: "POST",
        body: { test: "secret-body" },
      }),
    ).toEqual({ status: 200, json: { signedIn: true, method: "POST" } });
    await act("fetch", { path: "/api/12345?privateflag&%74oken=test" });
    const network = await act("network");
    expect(network).toMatchObject({
      entries: expect.arrayContaining([
        expect.objectContaining({
          method: "POST",
          path: "/api/:id",
          query: ["q"],
          status: 200,
          type: "json",
        }),
      ]),
    });
    expect(JSON.stringify(network)).not.toMatch(
      /hidden-value|secret-body|test=fixture|12345|privateflag|%74oken/u,
    );
    await expect(
      act("fetch", { path: "/api/12345", headers: { authorization: "invalid" } }),
    ).rejects.toThrow("Headers are fixed");
    await expect(act("fetch", { path: "/api/one|two" })).rejects.toThrow("Invalid path");
    await expect(act("fetch", { path: "//other.example/" })).rejects.toThrow();
    await expect(act("fetch", { path: "/redirect" })).rejects.toThrow();
    await expect(act("goto", { url: "https://other.example/" })).rejects.toThrow();
    expect(await act("goto", { url: origin + "/next" })).toBe(true);
    await pool.invoke(grant, "browser_close_tab", { ...scope, tabId });
    const second = await pool.invoke(grant, "browser_open_tab", { ...scope, url: origin + "/" });
    await expect(
      pool.invoke(grant, "browser_action", { ...scope, tabId: second.tabId, action: "network" }),
    ).rejects.toThrow();
    if (!closePage) throw new Error("Missing test page");
    await closePage();
    const replacement = await pool.invoke(grant, "browser_open_tab", {
      ...scope,
      url: origin + "/",
    });
    expect(replacement.tabId).not.toBe(second.tabId);
    await pool.invoke(grant, "browser_close_tab", { ...scope, tabId: replacement.tabId });
    const inspectionScope = { method: "POST", path: "/search", fields: ["count", "price"] };
    const ask = async () => {
      const result = await pool.invoke(grant, "browser_request_inspection", {
        ...scope,
        url: grant.url,
        scope: inspectionScope,
      });
      if (!("ticket" in result)) throw new Error("No ticket");
      return result.ticket;
    };
    const inspectTab = async (inspection: unknown, selected = grant) =>
      pool.invoke(selected, "browser_open_tab", {
        ...scope,
        url: grant.url,
        observeNetwork: true,
        inspection,
      });
    const denied = await ask();
    const content = { ...inspectionScope, level: "content", ticket: denied };
    await expect(inspectTab(content)).rejects.toThrow();
    expect(await pool.view(grant, "owner", "open", {})).toMatchObject({
      inspection: { ...inspectionScope, id: denied },
      origin,
    });
    await pool.view(grant, "owner", "open", { decision: { id: denied, allow: false } });
    await expect(inspectTab(content)).rejects.toThrow();
    const ticket = await ask();
    const reviewed = { ...content, ticket };
    await pool.view(grant, "owner", "open", { decision: { id: ticket, allow: true } });
    await expect(inspectTab(reviewed, { ...grant, identity: "other" })).rejects.toThrow();
    await expect(inspectTab({ ...reviewed, fields: ["total"] })).rejects.toThrow();
    await expect(inspectTab({ level: "schema", path: "/login", method: "POST" })).rejects.toThrow();
    for (const inspection of [reviewed, { level: "schema", method: "POST", path: "/search" }]) {
      const sampled = await inspectTab(inspection);
      const action = async (action: string, extra: Record<string, unknown> = {}) => {
        const result = await pool.invoke(grant, "browser_action", {
          ...scope,
          tabId: sampled.tabId,
          action,
          ...extra,
        });
        if (!("value" in result)) throw new Error("Missing result");
        return result.value;
      };
      await action("fill", { selector: "#query", text: "Blue + green" });
      await action("press", { selector: "#query", key: "Enter" });
      await action("wait", { selector: "#loaded" });
      const result = await action("network");
      expect(result).toMatchObject({
        observations: expect.arrayContaining([
          expect.objectContaining({ timing: "initial" }),
          expect.objectContaining({
            step: 2,
            candidate: {
              method: "GET",
              path: "/search",
              parameters: [{ key: "q", inputFromStep: 1 }],
            },
          }),
        ]),
        detail:
          inspection.level === "content"
            ? { request: { count: 2 }, response: { items: [{ price: 12 }] } }
            : {
                request: { count: "number" },
                response: { items: [{ price: "number", title: "string" }] },
              },
      });
      expect(JSON.stringify(result)).not.toMatch(
        /blue|green|sensitive|test-cookie|supersecret|private-key|unsafeTitle/iu,
      );
      await action("fill", { selector: "#query", text: "Blue + green" });
      await action("press", { selector: "#query", key: "Enter" });
      await action("fill", { selector: "#secret", text: "Sensitive" });
      await action("press", { selector: "#secret", key: "Enter" });
      const trace = JSON.stringify(await action("network"));
      expect(trace.match(/inputFromStep/gu)).toHaveLength(1);
      expect(trace).not.toMatch(/sensitive|supersecret/iu);
      const search = async (term: string) =>
        action("fetch", { path: "/search?q=" + encodeURIComponent(term) });
      expect(await search("Orange")).toMatchObject({
        status: 200,
        json: { items: [{ title: "Orange" }] },
      });
      await pool.invoke(grant, "browser_close_tab", { ...scope, tabId: sampled.tabId });
    }
    await expect(inspectTab(reviewed)).rejects.toThrow();
    for (const path of ["/results", "/lookup"]) {
      const { tabId } = await inspectTab({ level: "schema", method: "GET", path });
      await pool.invoke(grant, "browser_action", { ...scope, tabId, action: "fetch", path });
      const metadata = await pool.invoke(grant, "browser_action", {
        ...scope,
        tabId,
        action: "network",
      });
      expect(metadata).toMatchObject({
        value: {
          detail: null,
          observations: expect.arrayContaining([expect.objectContaining({ timing: "background" })]),
        },
      });
      await pool.invoke(grant, "browser_close_tab", { ...scope, tabId });
    }
    const live = { ...grant, app: "app_live", url: origin + "/" };
    const first = await pool.invoke(live, "browser_open_tab", { ...scope, url: live.url });
    await pool.invoke(live, "browser_eval", {
      ...scope,
      tabId: first.tabId,
      expression: `(async () => {
        const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt"]);
        const request = indexedDB.open("fixture",1);
        request.onupgradeneeded = () => request.result.createObjectStore("data");
        await new Promise((resolve,reject) => {
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const tx = request.result.transaction("data","readwrite");
            tx.objectStore("data").put({key, blob:new Blob(["preserved"])},1);
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
          }
        });
        localStorage.setItem("marker","saved");
        document.cookie = "native=restored; Secure";
        return true;
      })()`,
    });
    await pool.invoke(live, "browser_close_tab", { ...scope, tabId: first.tabId });
    const reopened = await pool.invoke(live, "browser_open_tab", { ...scope, url: live.url });
    const result = await pool.invoke(live, "browser_eval", {
      ...scope,
      tabId: reopened.tabId,
      expression: `(async () => {
        const value=await new Promise((resolve,reject)=>{
          const request=indexedDB.open("fixture");
          request.onerror=()=>reject(request.error);
          request.onsuccess=()=>{
            const read=request.result.transaction("data").objectStore("data").get(1);
            read.onsuccess=()=>resolve(read.result);
            read.onerror=()=>reject(read.error);
          };
        });
        return [value.key instanceof CryptoKey,value.key.extractable,await value.blob.text(),
          localStorage.getItem("marker"),document.cookie.includes("native=restored")];
      })()`,
    });
    expect(result).toMatchObject({ value: [true, false, "preserved", "saved", true] });
    await pool.invoke(live, "browser_close_tab", { ...scope, tabId: reopened.tabId });
  } finally {
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};

it.effect("drives an isolated page, observes metadata and calls a native WebMCP tool", () =>
  Effect.promise(exercisePrimitives),
);

const exerciseToolCalls = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-tool-calls-"));
  const origin = "https://app.fixture.example";
  const api = "https://api.fixture.example";
  const grant = {
    app: "app_calls",
    url: origin + "/",
    identity: "profile",
    tokenHash: digest(randomUUID()),
    origins: [origin, "https://*.fixture.example"] as const,
    expiresAt: Number.MAX_SAFE_INTEGER,
  };
  const options = {
    organization: "calls",
    executablePath,
    profileRoot,
    maxContexts: 1,
    tabMs: 60000,
    queueMs: 60000,
  };
  const runtime = createRuntime(options);
  const pool = sessions(
    {
      ...runtime,
      page: async (...args) => {
        const page = await runtime.page(...args);
        await page.route("https://*.fixture.example/**", (route) => {
          const request = route.request();
          const { pathname } = new URL(request.url());
          if (pathname === "/slow.js") return undefined;
          const cors = { "access-control-allow-origin": origin };
          if (pathname === "/history" || pathname === "/private")
            return route.fulfill({
              json: { form: request.postData()?.includes("C2") ? "C2" : "other" },
              headers:
                pathname === "/private"
                  ? { "access-control-allow-origin": "https://other.example" }
                  : cors,
            });
          return route.fulfill({
            contentType: "text/html",
            body:
              "<title>Calls</title>" +
              (pathname === "/slow" ? '<script async src="/slow.js"></script>' : ""),
          });
        });
        return page;
      },
    },
    snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex")),
    options,
  );
  const scope = { identity: "managed", target: "headless" };
  const open = (signal?: AbortSignal) =>
    pool.invoke(grant, "browser_open_tab", { ...scope, url: grant.url }, signal);
  const run = async (name: string, tabId: string, args: Record<string, unknown>) => {
    const reply = await pool.invoke(grant, "browser_" + name, { ...scope, tabId, ...args });
    return "value" in reply ? reply.value : reply;
  };
  const evaluate = (tabId: string, expression: string) => run("eval", tabId, { expression });
  try {
    await run("close_tab", (await open()).tabId, { keepWarm: true });
    const active: number[] = [];
    let running = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const { tabId } = await open();
        active.push(++running);
        await evaluate(tabId, "new Promise((done) => setTimeout(done, 60))");
        running--;
        await run("close_tab", tabId, { keepWarm: true });
      }),
    );
    expect(active).toEqual([1, 1, 1, 1]);

    const { tabId } = await open();
    options.queueMs = 200;
    await expect(open()).rejects.toThrow("Profile still in use");
    options.queueMs = 60000;
    await expect(pool.view(grant, "viewer", "open", {})).rejects.toThrow("Denied");
    const caller = new AbortController();
    const abandoned = expect(open(caller.signal)).rejects.toThrow("Profile still in use");
    caller.abort();
    await abandoned;

    await evaluate(tabId, "window.draft = 'unsent'");
    await expect(evaluate(tabId, "(() => { throw new Error('handler') })()")).rejects.toThrow();
    expect(await evaluate(tabId, "window.draft")).toBe("unsent");
    await run("close_tab", tabId, { keepWarm: "reload" });
    let leased = (await open()).tabId;
    expect(await evaluate(leased, "window.draft ?? null")).toBe(null);
    const action = (action: string, args: Record<string, unknown>) =>
      run("action", leased, { action, ...args });

    await action("goto", { url: origin + "/slow" });
    for (const kept of [true, false]) {
      await evaluate(leased, "window.visited = true");
      await run("close_tab", leased, { keepWarm: "reload" });
      leased = (await open()).tabId;
      expect(await evaluate(leased, "window.visited ?? false")).toBe(kept);
    }

    const send = (path: string, channel: string, extra = "") =>
      evaluate(
        leased,
        `(async () => {
          const body = new FormData();
          body.set("channel", "${channel}");
          ${extra}
          await fetch("${api}${path}", { method: "POST", body }).catch(() => undefined);
        })()`,
      );
    const match = {
      path: "/history",
      origin: "https://*.fixture.example",
      method: "POST",
      fields: { channel: "C2", cursor: null },
    };
    await send("/history", "C2");
    const wait = await action("response-start", { match });
    await send("/history", "C1");
    await send("/history", "C2", 'body.set("cursor", "next");');
    expect(await action("response-read", { wait, ms: 100 })).toEqual({ pending: true });
    await send("/history", "C2");
    expect(await action("response-read", { wait, ms: 5000 })).toEqual({
      status: 200,
      json: { form: "C2" },
    });
    await expect(action("response-read", { wait, ms: 0 })).rejects.toThrow("Unknown response");
    const unreadable = await action("response-start", { match: { ...match, path: "/private" } });
    await send("/private", "C2");
    expect(await action("response-read", { wait: unreadable, ms: 100 })).toEqual({ pending: true });
    for (const invalid of [
      { path: "//api.fixture.example/history" },
      { path: "/history?channel=C2" },
      { path: "/history", origin: "https://*.com" },
      { path: "/history", headers: {} },
    ])
      await expect(action("response-start", { match: invalid })).rejects.toThrow();
    await run("close_tab", leased, { keepWarm: true });
    const next = (await open()).tabId;
    await expect(
      run("action", next, { action: "response-read", wait: unreadable, ms: 0 }),
    ).rejects.toThrow("Unknown response");
  } finally {
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};

it.effect("queues calls on one profile and reads only the responses a page can read", () =>
  Effect.promise(exerciseToolCalls),
);

const exerciseHttpCache = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-http-cache-"));
  const root = join(profileRoot, "state");
  const options = { profileRoot, executablePath, maxContexts: 1 };
  const secret = randomBytes(32).toString("hex");
  const store = snapshots(root, secret);
  const key = digest("account") + "." + digest("policy");
  const site = "https://www.iana.org";
  const visit = async (save: boolean, store: ReturnType<typeof snapshots>) => {
    const runtime = createRuntime(options);
    try {
      await runtime.open(key, [site], store);
      const page = await runtime.page(key);
      const session = await page.context().newCDPSession(page);
      const cached: Record<string, boolean> = {};
      session.on("Network.responseReceived", ({ type, response }) => {
        cached[type] = response.fromDiskCache === true;
      });
      await session.send("Network.enable");
      await page.goto(site + "/help/example-domains", { waitUntil: "load" });
      const refused = await page.evaluate(() =>
        fetch("data:text/plain,test").then(
          () => false,
          () => true,
        ),
      );
      await runtime.release(key, save);
      return { stylesheet: cached.Stylesheet, script: cached.Script, refused };
    } finally {
      await runtime.close();
    }
  };
  try {
    const downloaded = { stylesheet: false, script: false, refused: true };
    const reused = { stylesheet: true, script: true, refused: true };
    expect(await visit(false, store)).toEqual(downloaded);
    expect(await store.load(key)).toBeUndefined();
    const saved = join(root, key + ".cache");
    const uploaded = new Map<string, Uint8Array<ArrayBuffer>>();
    const container = (name: string) =>
      snapshots(join(profileRoot, name), secret, {
        url: "https://storage.invalid/state/org",
        secret: "secret",
        send: async (request) => {
          const { pathname } = new URL(request.url);
          if (request.method === "PUT") uploaded.set(pathname, await request.bytes());
          const body = uploaded.get(pathname);
          return new Response(request.method === "PUT" ? null : body, {
            status: body ? 200 : 404,
            headers: { "x-snapshot-version": "v1" },
          });
        },
      });
    const stopped = container("stopped");
    expect(await visit(true, stopped)).toEqual(downloaded);
    await stopped.settled();
    expect([...uploaded.keys()].filter((path) => path.endsWith(".cache"))).toHaveLength(1);
    expect(await visit(true, container("replacement"))).toEqual(reused);
    expect((await readFile(saved)).includes("iana.org")).toBe(false);
    expect(await visit(true, store)).toEqual(reused);
    await writeFile(saved, "damaged");
    expect(await visit(true, store)).toEqual(downloaded);
    await store.erase(digest("account"));
    expect(await readdir(root)).toEqual([".erased-" + digest("account")]);
  } finally {
    await rm(profileRoot, { recursive: true, force: true });
  }
};

it.effect("reuses an encrypted HTTP cache after a restart without weakening page policy", () =>
  Effect.promise(exerciseHttpCache),
);

const exercisePartitionPolicies = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-partition-policies-"));
  const options = { profileRoot, executablePath, maxContexts: 2, partitionProxies: true };
  const store = snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex"));
  const runtime = createRuntime(options);
  const a = digest("first"),
    b = digest("second");
  const first = "https://example.com",
    second = "https://example.org";
  try {
    const opening = runtime.open(a, [first], store);
    if (process.env.BROWSER_PARTITION_PROXIES !== "1") {
      await expect(opening).rejects.toThrow("Partition proxy verification failed");
      return;
    }
    const root = await opening;
    expect(await runtime.open(b, [second], store, true)).toBe(root);
    const one = await runtime.page(a),
      two = await runtime.page(b);
    await Promise.all([one.goto(first), two.goto(second)]);
    expect(await one.evaluate(() => typeof Worker)).toBe("undefined");
    expect(await two.evaluate(() => typeof Worker)).toBe("function");
    await one.evaluate(async () => {
      document.cookie = "managed=first; Secure";
      localStorage.setItem("profile", "one");
      const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
      ]);
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open("managed", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("data");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("data", "readwrite");
        tx.objectStore("data").put({ key, blob: new Blob(["persisted"]) }, 1);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    });
    await expect(
      two.evaluate(
        async (url) =>
          fetch(url, { mode: "no-cors" })
            .then(() => true)
            .catch(() => false),
        first,
      ),
    ).resolves.toBe(false);
    await runtime.release(a, true);
    expect(two.isClosed()).toBe(false);
    expect((await store.load(a))?.nativeFiles?.some((f) => f.path.startsWith("IndexedDB/"))).toBe(
      true,
    );
    await root.close();
    await runtime.open(a, [first], store);
    const reopened = await runtime.page(a);
    await reopened.goto(first);
    expect(
      await reopened.evaluate(async () => {
        const req = indexedDB.open("managed");
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const value = await new Promise<{ key: CryptoKey; blob: Blob }>((resolve, reject) => {
          const read = db.transaction("data").objectStore("data").get(1);
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(read.error);
        });
        return [
          localStorage.getItem("profile"),
          document.cookie.includes("managed=first"),
          value.key instanceof CryptoKey,
          value.key.extractable,
          await value.blob.text(),
        ];
      }),
    ).toEqual(["one", true, true, false, "persisted"]);
    await runtime.release(a, true);
  } finally {
    await runtime.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};

it.effect("requires verified partition proxies before sharing a process across sites", () =>
  Effect.promise(exercisePartitionPolicies),
);

const exerciseOrganizations = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const stateDirectory = await mkdtemp(join(tmpdir(), "executor-organizations-"));
  const start = () =>
    startBrowserHost({
      executablePath,
      stateDirectory,
      partitionProxies: false,
      scope: { mode: "self-host", snapshotKey },
    });
  const snapshotKey = randomBytes(32).toString("hex");
  let host = await start();
  const url = "https://example.com/";
  const token = randomBytes(32).toString("base64url");
  const call = (organization: string, name: string, args: Record<string, unknown>) =>
    fetch(host.settings.url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "x-executor-browser-secret": host.settings.secret,
        "x-executor-app-id": "app_same",
        "x-executor-browser-profile": "acc_same",
        "x-executor-browser-site": url,
        ...(organization ? { "x-executor-organization": organization } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "browser_" + name,
          arguments: { identity: "managed", target: "headless", ...args },
        },
      }),
    });
  const invoke = async (org: string, name: string, args: Record<string, unknown>) => {
    const response = await call(org, name, args);
    expect(response.status).toBe(200);
    const { result } = await response.json();
    expect(result.isError).toBeUndefined();
    return result.structuredContent;
  };
  try {
    expect((await call("", "open_tab", { url })).status).toBe(403);
    expect((await fetch(host.settings.url, { method: "POST" })).status).toBe(401);
    for (const restore of [false, true]) {
      for (const org of ["org_one", "org_two"]) {
        const { tabId } = await invoke(org, "open_tab", { url });
        const { value } = await invoke(org, "eval", {
          tabId,
          expression: 'localStorage.getItem("org")',
        });
        expect(value).toBe(restore ? org : null);
        if (!restore)
          await invoke(org, "eval", {
            tabId,
            expression: 'localStorage.setItem("org",' + JSON.stringify(org) + ")",
          });
        await invoke(org, "close_tab", { tabId });
      }
      if (!restore) {
        await host.close();
        await expect(fetch(host.settings.url)).rejects.toThrow();
        host = await start();
      }
    }
    const erase = (organization: string, secret: string, body: object) =>
      fetch(new URL("/erase", host.settings.url), {
        method: "POST",
        headers: { "x-executor-browser-secret": secret, "x-executor-organization": organization },
        body: JSON.stringify(body),
      });
    const account = {
      scope: "account",
      account: "acc_same",
    };
    expect((await erase("org_one", token, account)).status).toBe(401);
    await invoke("org_one", "open_tab", { url });
    expect((await erase("org_one", host.settings.secret, account)).status).toBe(204);
    await host.close();
    host = await start();
    await expect(invoke("org_one", "open_tab", { url })).rejects.toThrow();
    const { tabId } = await invoke("org_two", "open_tab", { url });
    expect(
      (await invoke("org_two", "eval", { tabId, expression: 'localStorage.getItem("org")' })).value,
    ).toBe("org_two");
    expect((await erase("org_two", host.settings.secret, { scope: "organization" })).status).toBe(
      204,
    );
    await expect(invoke("org_two", "open_tab", { url })).rejects.toThrow();
  } finally {
    await host.close();
    await rm(stateDirectory, { recursive: true, force: true });
  }
};

it.effect("isolates identical profile IDs across self-host organizations after restart", () =>
  Effect.promise(exerciseOrganizations),
);

const exerciseStream = async (video = false) => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-viewer-stream-"));
  const secret = randomBytes(32).toString("hex");
  const tenant = {
    organization: "org_stream",
    automatic: true,
    snapshotKey: randomBytes(32).toString("hex"),
    grants: [],
  };
  const settings = {
    organization: tenant.organization,
    profileRoot,
    executablePath,
    maxContexts: 2,
    tabMs: 30000,
  };
  let rowRendered!: () => void;
  const rendered = new Promise<void>((resolve) => {
    rowRendered = resolve;
  });
  let finishLoading!: () => void;
  const deferred = new Promise<void>((resolve) => {
    finishLoading = resolve;
  });
  const runtime = createRuntime(settings);
  const pool = sessions(
    {
      ...runtime,
      open: async (...args) => {
        const context = await runtime.open(...args);
        await context.route("https://stream.example/**", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: `
      <div id="list" style="height:300px;width:400px;overflow:auto">
        <div style="height:3000px"></div>
      </div>
      <script defer src="/deferred.js"></script>
      <script>
      const list=document.getElementById("list");
      list.onscroll=()=>{
        const top=Math.floor(list.scrollTop/100)*100;
        if(top!==900)return;
        list.firstElementChild.innerHTML='<button style="margin-top:900px;width:300px;height:90px" onclick="tone()">Play</button>';
        fetch("/rendered");
      };
      let hue=0;
      const animate=setInterval(()=>{
        document.body.style.background="hsl("+(hue++*7%360)+" 100% 50%)";
        if(hue===40)clearInterval(animate);
      },40);
      function tone(){
        const ctx=new AudioContext();
        const oscillator=ctx.createOscillator();
        oscillator.connect(ctx.destination);
        oscillator.start();
        oscillator.stop(ctx.currentTime+1);
      }
      </script>`,
          }),
        );
        await context.route("https://stream.example/rendered", (route) => {
          rowRendered();
          return route.fulfill({ status: 204 });
        });
        await context.route("https://stream.example/deferred.js", async (route) => {
          await deferred;
          await route.fulfill({ contentType: "application/javascript", body: "" });
        });
        return context;
      },
    },
    snapshots(join(profileRoot, "state"), tenant.snapshotKey),
    settings,
  );
  const server = browserServer(secret, tenant, pool);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    const post = (action: string, args: object = {}, owner = "1") =>
      fetch("http://127.0.0.1:" + address.port + "/viewer", {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: {
          "x-executor-browser-secret": secret,
          "x-executor-organization": tenant.organization,
          "x-executor-app-id": "app_stream",
          "x-executor-browser-site": "https://stream.example/",
          "x-executor-browser-profile": "acc_stream",
          "x-executor-viewer-owner": owner.repeat(64),
          "x-executor-viewer-action": action,
        },
        body: JSON.stringify({ width: 640, height: 480, ...args }),
      });
    const { session } = await (await post("open")).json();
    expect((await post("stream", { session }, "2")).status).toBe(410);
    const stream = await post("stream", {
      session,
      rtc: false,
      adaptive: video,
      lossless: video,
      pixelRatio: 2,
      codecs: video ? ["vp8"] : [],
    });
    expect(stream.headers.get("content-type")).toBe(video ? videoType : "application/x-ndjson");
    const body = stream.body;
    if (!body) throw new Error("Missing media stream");
    expect((await post("signal", { session }, "2")).status).toBe(410);
    if (!video) {
      const first = await (await post("frame", { session })).json();
      expect(first.image).toMatch(/^\/9j\//u);
    }
    finishLoading();
    const event = { type: "scroll", x: 50, y: 50, deltaX: 0, deltaY: 900 };
    expect((await post("input", { session, event })).status).toBe(200);
    await rendered;
    expect((await post("input", { session, event: { type: "click", x: 50, y: 50 } })).status).toBe(
      200,
    );
    const decoder = new TextDecoder();
    let buffer = "";
    let frames = 0;
    let sound = false;
    let streamId: string | undefined;
    let requested = false;
    let resized = false;
    let detailed = false;
    let replacement: string | undefined;
    const decode = packets((kind, data) => {
      if (kind === 0) {
        const control = JSON.parse(decoder.decode(data));
        if (control.streamId) streamId = control.streamId;
        if (control.audio && Buffer.from(control.audio, "base64").some((x) => x !== 0))
          sound = true;
      } else if (kind === 3) {
        const png = new DataView(data.buffer, data.byteOffset, data.byteLength);
        expect(png.getUint32(0)).toBe(0x89504e47);
        if (requested && png.getUint32(16) === 2048) {
          expect(png.getUint32(20)).toBe(1080);
          resized = true;
        } else {
          expect(png.getUint32(16)).toBe(1280);
          expect(png.getUint32(20)).toBe(960);
          detailed = true;
        }
      } else {
        if (!frames) {
          expect(kind).toBe(1);
          // external: VP8 key frames store the coded dimensions in little-endian words.
          const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
          expect(header.getUint16(6, true) & 0x3fff).toBe(1280);
          expect(header.getUint16(8, true) & 0x3fff).toBe(960);
        }
        frames++;
      }
    });
    await body.pipeTo(
      new WritableStream({
        async write(value) {
          if (video) decode(value);
          else {
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) {
              const message = JSON.parse(line);
              if (message.image) frames++;
              if (message.audio && Buffer.from(message.audio, "base64").some((x) => x !== 0))
                sound = true;
            }
          }
          if (video && detailed && !requested) {
            expect(streamId).toBeTruthy();
            requested = true;
            const answer = { streamId, width: 2048, height: 1080, pixelRatio: 1 };
            expect((await post("signal", { session, answer }, "2")).status).toBe(410);
            expect((await post("signal", { session, answer })).status).toBe(200);
          }
          if (!replacement && sound && frames >= 4 && (!video || resized))
            replacement = (await (await post("open")).json()).session;
        },
      }),
    );
    if (video) {
      expect(detailed).toBe(true);
      expect(resized).toBe(true);
    }
    expect(sound).toBe(true);
    expect(frames).toBeGreaterThanOrEqual(4);
    expect(replacement).toBeTruthy();
    expect(replacement).not.toBe(session);
    expect((await post("signal", { session })).status).toBe(410);
    expect((await post("close", { session: replacement })).status).toBe(200);
  } finally {
    finishLoading();
    server.close();
    server.closeAllConnections();
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};
it.effect("streams moving frames and tab audio only to the current viewer", () =>
  Effect.promise(() => exerciseStream()),
);

const exerciseWatchers = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-watcher-"));
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  const callbacks = on(listener, "request");
  const options = {
    watcherTarget: { origin: "http://127.0.0.1:" + address.port },
    executablePath,
    profileRoot,
    organization: "watch",
    maxContexts: 2,
    tabMs: 120000,
  };
  const tenant = {
    organization: "watch",
    automatic: true,
    grants: [],
    snapshotKey: randomBytes(32).toString("hex"),
  };
  const site = "https://fixture.example/";
  const grant = declaredGrant(tenant, "app_watch", site + " watchers");
  const runtime = createRuntime(options);
  let trigger: (() => Promise<void>) | undefined;
  const pool = sessions(
    {
      ...runtime,
      page: async (key) => {
        const page = await runtime.page(key);
        await page.route("https://fixture.example/**", (route) => {
          if (route.request().url().includes("/api"))
            return route.fulfill({ json: { private: "body-secret" } });
          return route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><div id="inbox"></div>',
          });
        });
        await page.routeWebSocket("wss://fixture.example/live", (socket) =>
          socket.onMessage(() => socket.send("frame-secret")),
        );
        trigger = () =>
          page.evaluate(async () => {
            document.querySelector("#inbox")?.append("message-secret");
            new Notification("title-secret", { body: "notification-secret" });
            await fetch("/api?q=query-secret");
            await new Promise<void>((resolve, reject) => {
              const socket = new WebSocket("wss://fixture.example/live");
              socket.onopen = () => socket.send("ping");
              socket.onerror = () => reject(new Error("socket error"));
              socket.onmessage = () => {
                socket.close();
                resolve();
              };
            });
          });
        return page;
      },
    },
    snapshots(join(profileRoot, "state"), tenant.snapshotKey),
    options,
  );
  const scope = { identity: "managed", target: "headless" };
  const sources = {
    notifications: true,
    selector: "#inbox",
    responsePath: "/api",
    socketPath: "/live",
  };
  const read = async (after?: string) => {
    const result = await pool.invoke(grant, "browser_watch", { ...scope, sources, after });
    if (!("events" in result)) throw new Error("No watcher batch");
    return result;
  };
  try {
    await expect(
      pool.invoke(declaredGrant(tenant, "app_watch", site), "browser_watch", { ...scope, sources }),
    ).rejects.toThrow();
    await expect(
      pool.invoke(grant, "browser_watch", {
        ...scope,
        sources: { responsePath: "//other.example/api" },
      }),
    ).rejects.toThrow();
    const first = await read();
    expect(first.events).toEqual([]);
    if (!trigger) throw new Error("No watcher page");
    await trigger();
    const batch = await read(first.cursor);
    expect(batch.events.map((row) => row.source).sort()).toEqual([
      "dom",
      "notification",
      "response",
      "websocket",
    ]);
    expect(JSON.stringify(batch)).not.toContain("secret");
    expect(await read(first.cursor)).toEqual(batch);
    expect((await read(batch.cursor)).events).toEqual([]);
    const viewer = await pool.view(grant, "viewer", "open", {});
    await expect(read(batch.cursor)).rejects.toThrow();
    await pool.invoke(grant, "browser_unwatch", scope);
    if (!("session" in viewer)) throw new Error("Expected viewer");
    await pool.view(grant, "viewer", "close", { session: viewer.session });
    expect((await read(batch.cursor)).gap).toBe(true);
    const tab = await pool.invoke(grant, "browser_open_tab", { ...scope, url: grant.url });
    await expect(read()).rejects.toThrow();
    await pool.invoke(grant, "browser_close_tab", { ...scope, tabId: tab.tabId });
    const restarted = await read();
    await pool.invoke(grant, "browser_unwatch", scope);
    expect((await read(restarted.cursor)).gap).toBe(true);
    await pool.invoke(grant, "browser_unwatch", scope);
    const hook = { subscription: "whk_test", key: randomBytes(32).toString("hex") };
    const subscribe = () => pool.invoke(grant, "browser_subscribe", { ...scope, sources, hook });
    const receive = async () => {
      const [request, response] = (await callbacks.next()).value as [
        IncomingMessage,
        ServerResponse,
      ];
      let nonce = "";
      for await (const chunk of request) nonce += chunk;
      expect(request.url).toBe("/api/webhooks/app_watch/whk_test");
      expect(nonce).toMatch(/^[a-f0-9-]{36}$/u);
      expect(request.headers["x-executor-watcher"]).toBe(
        createHmac("sha256", hook.key)
          .update(hook.subscription + "." + nonce)
          .digest("hex"),
      );
      const args = { ...scope, subscription: hook.subscription, nonce };
      const claim = () => pool.invoke(grant, "browser_signals", args);
      const batch = await claim();
      if (!("events" in batch)) throw new Error("Missing batch");
      await expect(claim()).rejects.toThrow();
      return { batch, args, response };
    };
    await subscribe();
    const initial = await receive();
    expect(initial.batch.gap).toBe(true);
    initial.response.writeHead(204).end();
    for (const [account, expected] of [
      ["acc_b", null],
      ["acc_c", null],
      ["acc_b", "acc_b"],
    ] as const) {
      const sibling = profileGrant(grant, account);
      if (!sibling) throw new Error("Missing profile");
      const { tabId } = await pool.invoke(sibling, "browser_open_tab", {
        ...scope,
        url: sibling.url,
      });
      const previous = await pool.invoke(sibling, "browser_eval", {
        ...scope,
        tabId,
        expression: 'localStorage.getItem("account")',
      });
      expect(previous).toMatchObject({ value: expected });
      await pool.invoke(sibling, "browser_eval", {
        ...scope,
        tabId,
        expression: 'localStorage.setItem("account", "' + account + '")',
      });
      expect(await pool.invoke(sibling, "browser_close_tab", { ...scope, tabId })).toMatchObject({
        session: "saved",
      });
    }
    await subscribe();
    const pause = await pool.invoke(grant, "browser_open_tab", { ...scope, url: grant.url });
    await pool.invoke(grant, "browser_close_tab", { ...scope, tabId: pause.tabId });
    const opening = await receive();
    const notify = trigger;
    await notify();
    opening.response.writeHead(204).end();
    const failed = await receive();
    expect(failed.batch.events.map((event) => event.source).sort()).toEqual([
      "dom",
      "notification",
      "response",
      "websocket",
    ]);
    failed.response.writeHead(503).end();
    const retry = await receive();
    expect(retry.batch).toEqual(failed.batch);
    await expect(pool.invoke(grant, "browser_observe_snapshot", failed.args)).rejects.toThrow();
    expect(await pool.invoke(grant, "browser_observe_snapshot", retry.args)).toHaveProperty(
      "snapshot",
    );
    await notify();
    retry.response.writeHead(204).end();
    const next = await receive();
    expect(next.batch.gap).toBe(false);
    expect(next.batch.cursor).not.toBe(retry.batch.cursor);
    next.response.writeHead(204).end();
    const manual = await pool.invoke(grant, "browser_open_tab", { ...scope, url: grant.url });
    await pool.invoke(grant, "browser_close_tab", { ...scope, tabId: manual.tabId });
    const resumed = await receive();
    expect(resumed.batch.gap).toBe(true);
    resumed.response.writeHead(204).end();
    await pool.invoke(grant, "browser_unsubscribe", { ...scope, subscription: hook.subscription });
    await expect(pool.invoke(grant, "browser_signals", resumed.args)).rejects.toThrow();
    expect((await read()).events).toEqual([]);
  } finally {
    listener.close();
    listener.closeAllConnections();
    await pool.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};
it.effect("watches opted-in profiles, bounds signals and yields to viewers and tools", () =>
  Effect.promise(exerciseWatchers),
);

it.effect("streams encoded tab video and sound to the current viewer", () =>
  Effect.promise(() => exerciseStream(true)),
);

if (process.platform === "darwin")
  it.effect("hands a native window back to tools on close", () =>
    Effect.promise(async () => {
      const executablePath = process.env.EXECUTOR_BROWSE_BIN;
      if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
      const profileRoot = await mkdtemp(join(tmpdir(), "executor-window-"));
      const opts = {
        organization: "test",
        nativeWindow: true,
        profileRoot,
        executablePath,
        maxContexts: 2,
        tabMs: 30000,
      };
      const grant = {
        app: "app_window",
        identity: "profile:acc_window",
        url: "https://window.example/",
        origins: ["https://window.example"] as const,
        tokenHash: digest("test"),
        expiresAt: Number.MAX_SAFE_INTEGER,
      };
      const runtime = createRuntime(opts);
      let page!: import("playwright").Page;

      const pool = sessions(
        {
          ...runtime,
          async page(...args) {
            page = await runtime.page(...args);
            await page.route("https://window.example/**", (r) =>
              r.fulfill({ contentType: "text/html", body: "<title>Window test</title>" }),
            );
            return page;
          },
        },
        snapshots(profileRoot, randomBytes(32).toString("hex")),
        opts,
      );
      const open = () =>
        pool.invoke(grant, "browser_open_tab", {
          identity: "managed",
          target: "headless",
          url: grant.url,
        });
      try {
        expect(await pool.view(grant, "owner", "open", { native: true })).toMatchObject({
          native: true,
        });
        await expect(open()).rejects.toThrow("Denied");
        await expect(pool.view(grant, "second", "open", { native: true })).rejects.toThrow(
          "Denied",
        );
        expect(await pool.view(grant, "owner", "open", { native: true })).toMatchObject({
          native: true,
        });
        await page.evaluate(() => {
          document.cookie = "x=hello";
          localStorage.test = "saved";
        });
        await page.close();

        await open();
        expect(await page.evaluate(() => [document.cookie, localStorage.test])).toEqual([
          "x=hello",
          "saved",
        ]);
      } finally {
        await pool.close();
        await rm(profileRoot, { recursive: true, force: true });
      }
    }),
  );
