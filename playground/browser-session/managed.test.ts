import { packets, viewType } from "../../packages/ui/src/implementation/dashboard/browser-view.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createSocket } from "node:dgram";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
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
  type Grant,
} from "../../packages/browser/src/policy.ts";
import { startBrowserHost } from "../../packages/browser/src/host.ts";
import { interactive } from "../../packages/browser/src/interactive.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { browserEndpoint } from "../../packages/browser/src/server.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { digest, snapshots } from "../../packages/browser/src/state.ts";

const serve = (
  secret: string,
  tenant: Parameters<typeof declaredGrant>[0],
  pool: ReturnType<typeof sessions>,
) =>
  browserEndpoint(
    secret,
    () => ({ tenant, pool, hostOrganization: tenant.organization }),
    () => pool.close(),
  );

it("uses a single web allowlist without granting tools third-party page access", () => {
  const tenant = {
    organization: "local",
    snapshotKey: "a".repeat(64),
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

const expectBrowserDetails = async (page: Page) => {
  const sent = page.waitForRequest("https://example.com/details");
  const details = await page.evaluate(async () => {
    await fetch("/details").catch(() => undefined);
    const { userAgentData } = navigator as Navigator & {
      userAgentData: {
        getHighEntropyValues: (hints: string[]) => Promise<{
          brands: { brand: string }[];
          fullVersionList: { brand: string }[];
        }>;
      };
    };
    const builtIns = [WebSocket, HTMLMediaElement.prototype.play, AudioNode.prototype.connect];
    return {
      replaced: builtIns.filter((item) => !/\[native code\]/u.test(String(item))).length,
      added: Object.getOwnPropertyNames(window).filter((name) => name.startsWith("__")),
      webdriver: navigator.webdriver,
      userAgent: navigator.userAgent,
      hints: await userAgentData.getHighEntropyValues(["fullVersionList", "platformVersion"]),
    };
  });
  const headers = await (await sent).allHeaders();
  expect(details).toMatchObject({ replaced: 0, added: [], webdriver: false });
  expect(details.userAgent).not.toContain("Headless");
  expect(headers["user-agent"]).toBe(details.userAgent);
  expect(headers["sec-ch-ua"]).toContain('"Chromium"');
  const { brands, fullVersionList } = details.hints;
  expect(brands).toContainEqual(expect.objectContaining({ brand: "Chromium" }));
  expect(fullVersionList.map(({ brand }) => brand)).toEqual(brands.map(({ brand }) => brand));
  expect(details.hints).toMatchObject({ platformVersion: expect.stringMatching(/\d/u) });
};

// external: macOS shows a hidden app again whenever something activates it.
const showWindow = `function run([root]) {
  ObjC.import("AppKit");
  const shell = Application.currentApplication();
  shell.includeStandardAdditions = true;
  const running = (id) => $.NSRunningApplication.runningApplicationWithProcessIdentifier(id);
  const ids = shell.doShellScript("/usr/bin/pgrep -f -- '--user-data-dir=" + root + "'");
  const id = ids.split("\\r").map(Number).find((id) => {
    const app = running(id);
    return !app.isNil() && Number(app.activationPolicy) === 0;
  });
  if (!running(id).isHidden) return "visible before";
  running(id).unhide;
  for (let quiet = 0; quiet < 300; quiet = running(id).isHidden ? quiet + 1 : 0) delay(0.001);
  return "hidden again";
}`;

it("saves the local viewer profile but not its public network access", async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-signin-"));
  const tenant = {
    organization: "local",
    snapshotKey: randomBytes(32).toString("hex"),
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
    const screen = { width: 1728, height: 1117 };
    const view = await pool.view(grant, "owner", "open", { ...size, screen });
    if (!("session" in view) || !view.session) throw new Error("Missing session");
    const session = view.session;
    await expect(open("https://example.com/")).rejects.toThrow("Denied");
    const viewer = await page.mock.results[0]!.value;
    expect(
      await viewer.evaluate(() => [innerWidth, window.screen.width, window.screen.height]),
    ).toEqual([size.width, screen.width, screen.height]);
    expect(
      await viewer.evaluate(() => [window.screenX, window.screenY, "ModelContext" in window]),
    ).toEqual([0, 0, false]);
    await viewer.evaluate(() =>
      addEventListener("mousedown", (event) => {
        const left = event.screenX - event.clientX - window.screenX;
        const top = event.screenY - event.clientY - window.screenY;
        document.title = [left + innerWidth - outerWidth, top + innerHeight - outerHeight].join();
      }),
    );
    await pool.view(grant, "owner", "input", {
      session,
      events: [{ type: "click", x: 200, y: 150 }],
    });
    expect(await viewer.title()).toBe("0,0");
    if (process.platform === "darwin")
      expect(
        (
          await promisify(execFile)(
            "/usr/bin/osascript",
            ["-l", "JavaScript", "-e", showWindow, profileRoot],
            { timeout: 10_000 },
          )
        ).stdout.trim(),
      ).toBe("hidden again");
    await viewer.evaluate(() => localStorage.setItem("profile-marker", "saved"));
    await expectBrowserDetails(viewer);
    await viewer.goto("https://example.org/");
    expect(await pool.view(grant, "owner", "stream", { ...size, session })).toEqual({});
    await expect(pool.view(grant, "owner", "close", { session })).resolves.toMatchObject({
      saved: true,
    });
    await expect(open("https://example.org/")).rejects.toThrow("Denied");
    const tab = await open("https://example.com/");
    const agent = await page.mock.results[1]!.value;
    expect(await agent.evaluate(() => localStorage.getItem("profile-marker"))).toBe("saved");
    await expectBrowserDetails(agent);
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

it("runs page features in agent tabs without letting them past the allowed hosts", async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-features-"));
  const runtime = createRuntime({ executablePath, profileRoot, maxContexts: 1 });
  const store = snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex"));
  const listener = createSocket("udp4");
  let escaped = 0;
  listener.on("message", () => escaped++);
  listener.bind(0);
  await once(listener, "listening");
  const address = Object.values(networkInterfaces())
    .flat()
    .find((item) => item?.family === "IPv4" && !item.internal)?.address;
  if (!address) throw new Error("Missing network interface");
  try {
    const context = await runtime.open("features", ["https://example.com"], store);
    await context.route("https://example.com/worker.js", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `addEventListener("install", () => skipWaiting());
          addEventListener("activate", (event) => event.waitUntil(clients.claim()));
          addEventListener("fetch", (event) => {
            const { pathname } = new URL(event.request.url);
            if (pathname === "/from-worker") event.respondWith(new Response("worker"));
            if (pathname === "/through-worker")
              event.respondWith(
                fetch("https://example.org/", { mode: "no-cors" }).then(
                  () => new Response("reached"),
                  () => new Response("refused"),
                ),
              );
          });`,
      }),
    );
    const page = await runtime.page("features");
    await page.goto("https://example.com/");
    const seen = await page.evaluate(async () => {
      const shared = new SharedWorker(
        URL.createObjectURL(
          new Blob([
            `onconnect = async ({ ports: [port] }) => {
              const reach = (url) => fetch(url, { mode: "no-cors" }).then(() => "reached", () => "refused");
              port.postMessage({
                allowed: await reach("https://example.com/"),
                other: await reach("https://example.org/"),
                agent: navigator.userAgent,
              });
            };`,
          ]),
        ),
      );
      const sharedWorker = await new Promise((resolve) => {
        shared.port.onmessage = ({ data }) => resolve(data);
      });
      await navigator.serviceWorker.register("/worker.js");
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise((resolve) =>
          navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }),
        );
      const text = (path: string) => fetch(path).then((response) => response.text());
      return {
        sharedWorker,
        serviceWorker: [await text("/from-worker"), await text("/through-worker")],
      };
    });
    expect(seen).toEqual({
      sharedWorker: {
        allowed: "reached",
        other: "refused",
        agent: expect.not.stringContaining("Headless"),
      },
      serviceWorker: ["worker", "refused"],
    });

    const connecting = page.evaluate(
      async (target) => {
        const connection = new RTCPeerConnection({
          iceServers: [
            { urls: "stun:" + target },
            { urls: "turn:" + target + "?transport=udp", username: "user", credential: "secret" },
          ],
        });
        connection.createDataChannel("data");
        const gathered = new Promise<void>((resolve) => {
          connection.onicegatheringstatechange = () => {
            if (connection.iceGatheringState === "complete") resolve();
          };
        });
        await connection.setLocalDescription(await connection.createOffer());
        const transport = new WebTransport("https://" + target + "/");
        const refused = await transport.ready.then(
          () => false,
          () => true,
        );
        transport.closed.catch(() => undefined);
        await gathered;
        return { refused, candidates: connection.localDescription?.sdp.includes("a=candidate") };
      },
      address + ":" + listener.address().port,
    );
    connecting.catch(() => undefined);
    await Promise.race([connecting, once(listener, "message")]);
    expect(escaped).toBe(0);
    expect(await connecting).toEqual({ refused: true, candidates: false });

    const opens = async (url: string) => {
      const opened = page.waitForEvent("popup");
      await page.evaluate((target) => void window.open(target), url);
      return opened;
    };
    const popup = await opens("https://example.com/?popup");
    await popup.waitForURL("https://example.com/?popup");
    expect(await popup.evaluate(() => !!window.opener)).toBe(true);
    const outside = await opens("https://example.org/");
    if (!outside.isClosed()) await outside.waitForEvent("close");
    expect(popup.isClosed()).toBe(false);
    await runtime.release("features", false);
    expect(popup.isClosed()).toBe(true);
  } finally {
    listener.close();
    await runtime.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
});

it("passes mouse movement and held buttons and keys to the page", async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-input-"));
  const runtime = createRuntime({ executablePath, profileRoot, maxContexts: 1 });
  const store = snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex"));
  try {
    await runtime.open("input", ["https://example.com"], store);
    const page = await runtime.page("input");
    await page.goto("https://example.com/");
    await page.evaluate(() => {
      document.body.innerHTML =
        '<style>p:hover{color:red}</style><p style="position:fixed;inset:0;margin:0">word</p><input>';
      const seen: string[] = [];
      Reflect.set(window, "seen", seen);
      for (const type of ["mousemove", "mousedown", "mouseup", "dblclick"])
        addEventListener(type, (event) => {
          if (event instanceof MouseEvent) seen.push(`${type} ${event.clientX} ${event.buttons}`);
        });
      for (const type of ["keydown", "keyup"])
        addEventListener(type, (event) => {
          if (event instanceof KeyboardEvent)
            seen.push(`${type} ${event.key} ${event.shiftKey} ${event.repeat}`);
        });
    });
    const seen = () =>
      page.evaluate(() => {
        const events: string[] = Reflect.get(window, "seen");
        return events.splice(0);
      });
    const viewer = interactive(page);
    await viewer.input({ type: "move", x: 20, y: 10 });
    expect(await page.locator("p").evaluate((item) => getComputedStyle(item).color)).toBe(
      "rgb(255, 0, 0)",
    );
    await viewer.input({ type: "press", x: 20, y: 10, clicks: 1 });
    expect(await seen()).toEqual(["mousemove 20 0", "mousedown 20 1"]);
    await viewer.input({ type: "release", x: 20, y: 10, clicks: 1 });
    await viewer.input({ type: "press", x: 20, y: 10, clicks: 2 });
    await viewer.input({ type: "release", x: 20, y: 10, clicks: 2 });
    expect(await seen()).toContain("dblclick 20 0");
    expect(await page.evaluate(() => String(getSelection()))).toBe("word");

    await page.locator("input").focus();
    for (const key of ["Shift", "A", "A"]) await viewer.input({ type: "key-down", key });
    expect(await seen()).toEqual([
      "keydown Shift true false",
      "keydown A true false",
      "keydown A true true",
    ]);
    await viewer.input({ type: "press", x: 20, y: 10, clicks: 1 });
    await seen();
    await viewer.close();
    expect(await seen()).toEqual([
      "keyup Shift false false",
      "keyup A false false",
      "mouseup 20 0",
    ]);
    expect(await page.locator("input").inputValue()).toBe("AA");
  } finally {
    await runtime.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
});

it("shows a sign-in popup in the viewer and returns to the page behind it", async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-popup-"));
  const tenant = { organization: "local", snapshotKey: randomBytes(32).toString("hex") };
  const grant = declaredGrant(tenant, "app_popup", "https://example.com/");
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
  const secret = randomBytes(32).toString("hex");
  const server = browserEndpoint(
    secret,
    () => ({ tenant, pool, hostOrganization: tenant.organization }),
    () => pool.close(),
  );
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    let session: string | undefined;
    const post = async (action: string, args: object = {}) => {
      const response = await fetch("http://127.0.0.1:" + address.port + "/viewer", {
        method: "POST",
        headers: {
          "x-executor-browser-secret": secret,
          "x-executor-organization": tenant.organization,
          "x-executor-app-id": grant.app,
          "x-executor-browser-site": grant.url,
          "x-executor-browser-profile": "acc_popup",
          "x-executor-viewer-owner": "1".repeat(64),
          "x-executor-viewer-action": action,
        },
        body: JSON.stringify({ width: 800, height: 600, session, ...args }),
      });
      expect(response.status).toBe(200);
      return response;
    };
    const input = (event: object) => post("input", { events: [event] });
    const messages = async (until: string, run: () => Promise<unknown> = async () => undefined) => {
      const { body } = await post("stream", { rtc: false });
      if (!body) throw new Error("Missing stream");
      const enough = new AbortController();
      const seen: Record<string, unknown> = {};
      const read = packets((kind, data) => {
        if (kind !== 0) return;
        Object.assign(seen, JSON.parse(new TextDecoder().decode(data)));
        if (until in seen) enough.abort();
      });
      const done = body
        .pipeTo(new WritableStream({ write: read }), { signal: enough.signal })
        .catch((error: unknown) => {
          if (!enough.signal.aborted) throw error;
        });
      await run();
      await done;
      return seen;
    };
    const shown = async () => {
      const { origin, popup } = await messages("origin");
      return { origin, popup };
    };
    const switches = async (change: () => Promise<unknown>) => {
      expect(await messages("switched", change)).toMatchObject({ switched: true });
      return shown();
    };
    const click = () => input({ type: "click", x: 200, y: 200 });
    const behind = { origin: "https://example.com", popup: false };
    const front = { origin: "https://example.org", popup: true };

    ({ session } = await (await post("open")).json());
    const main: Page = await page.mock.results[0]!.value;
    const context = main.context();
    // external: Cloudflare answers this address with the user agent it received.
    await main.locator("body").evaluate((body) => {
      const button = body.appendChild(document.createElement("button"));
      button.style.cssText = "position:fixed;inset:0";
      button.onclick = () => {
        window.addEventListener("message", ({ data }) => (document.title = data));
        window.open("https://example.org/cdn-cgi/trace", "login", "popup,width=400,height=500");
      };
    });
    expect(await shown()).toEqual(behind);
    expect(await switches(click)).toEqual(front);
    const popup = context.pages().find((item) => item.url().startsWith("https://example.org/"));
    if (!popup) throw new Error("Missing popup");
    const received = await popup.locator("body").textContent();
    expect(received).toMatch(/^uag=Mozilla\/5\.0 /mu);
    expect(received).not.toContain("Headless");
    const signedIn = () =>
      popup.evaluate(() => {
        window.opener.postMessage("signed in", "https://example.com");
        window.close();
      });
    expect(await switches(signedIn)).toEqual(behind);
    expect(await main.title()).toBe("signed in");

    expect(await switches(click)).toEqual(front);
    expect(await switches(() => input({ type: "close-popup" }))).toEqual(behind);
    await input({ type: "close-popup" });
    expect(await shown()).toEqual(behind);

    expect(await switches(click)).toEqual(front);
    expect(await (await post("close")).json()).toMatchObject({ saved: true });
  } finally {
    server.close();
    server.closeAllConnections();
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
    origins: ["https://example.com"],
    expiresAt: Number.MAX_SAFE_INTEGER,
  };
  const tenant = {
    organization: randomUUID(),
    snapshotKey: randomBytes(32).toString("hex"),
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
  const server = serve(secret, tenant, pool);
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
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(wrong.status).toBe(403);
    const viewer = (headers: Record<string, string>) =>
      fetch("http://127.0.0.1:" + address.port + "/viewer", {
        method: "POST",
        headers: {
          "x-executor-app-id": "app_new",
          "x-executor-browser-secret": secret,
          "x-executor-organization": tenant.organization,
          "x-executor-viewer-owner": "0".repeat(64),
          "x-executor-viewer-action": "open",
          ...headers,
        },
        body: "{}",
      });
    expect((await viewer({ "x-executor-browser-profile": "acc_first" })).status).toBe(403);
    expect((await viewer({ "x-executor-browser-site": grant.url })).status).toBe(404);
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
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      });
    expect((await request("other", "acc_first")).status).toBe(403);
    expect((await request(tenant.organization)).status).toBe(403);
    expect((await request(tenant.organization, "acc_first")).status).toBe(200);
    for (const invalid of [
      "http://example.com/",
      "https://127.0.0.1/",
      "https://u@example.com/",
      "https://example.com:8443/",
    ])
      expect(() => declaredGrant(tenant, "app_new", invalid)).toThrow();
    expect(
      declaredGrant(tenant, "app_new", "https://example.com/ https://cdn.example.com").origins,
    ).toEqual(["https://example.com", "https://cdn.example.com"]);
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
      JSON.stringify([
        tenant.organization,
        grant.app,
        grant.identity,
        grant.origins,
        "https://example.com",
      ]),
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
    for (const action of ["stream", "input", "close"])
      await expect(pool.view(grant, owner, action, { session: view.session })).rejects.toThrow(
        "Unknown tab",
      );
    await expect(pool.view(grant, randomUUID(), "stream", { session })).rejects.toThrow(
      "Unknown tab",
    );
    await expect(read(session)).rejects.toThrow("Unknown tab");
    await expect(open()).rejects.toThrow("Denied");
    await pool.view(grant, owner, "input", {
      session,
      events: [{ type: "scroll", x: 80, y: 40, deltaX: 0, deltaY: 90 }],
    });
    await expect(
      pool.view(grant, owner, "input", {
        session,
        events: [{ type: "eval", expression: "document.cookie" }],
      }),
    ).rejects.toThrow("Invalid input");
    await pool.view(grant, owner, "close", { session });
    expect(profileGrant(grant, undefined)).toBeUndefined();
    expect(profileGrant(grant, "someone")).toBeUndefined();
    const first = profileGrant(grant, "acc_first");
    const secondProfile = profileGrant(grant, "acc_second");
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
        fetch("/search",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({count:2,password:"supersecret-value"})})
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
      page: async (...args) => {
        const page = await runtime.page(...args);
        closePage = () => page.close();
        return page;
      },
      open: async (...args) => {
        const context = await runtime.open(...args);
        await context.route(/.*/, async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          if (url.pathname === "/items") return route.fulfill({ json: [] });
          if (url.pathname === "/search")
            return route.fulfill({
              json: {
                items: [
                  {
                    title: url.searchParams.get("q") ?? "unsafeTitle",
                    price: 12,
                    token: "supersecret-value",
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
      requests: expect.arrayContaining([
        expect.objectContaining({
          method: "POST",
          url: origin + "/api/12345",
          query: { q: "hidden-value" },
          json: { test: "secret-body" },
          sendsCookies: true,
          status: 200,
          response: { signedIn: true, method: "POST" },
        }),
      ]),
    });
    expect(JSON.stringify(network)).not.toContain("test=fixture");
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
    const observed = await pool.invoke(grant, "browser_open_tab", {
      ...scope,
      url: grant.url,
      observeNetwork: true,
    });
    const action = async (action: string, extra: Record<string, unknown> = {}) => {
      const result = await pool.invoke(grant, "browser_action", {
        ...scope,
        tabId: observed.tabId,
        action,
        ...extra,
      });
      if (!("value" in result)) throw new Error("Missing result");
      return result.value;
    };
    await action("fill", { selector: "#query", text: "Blue + green" });
    await action("press", { selector: "#query", key: "Enter" });
    await action("wait", { selector: "#loaded" });
    const recorded = await action("network");
    expect(recorded).toMatchObject({
      requests: expect.arrayContaining([
        expect.objectContaining({ step: 0, url: origin + "/items", response: [] }),
        expect.objectContaining({
          step: 2,
          method: "GET",
          url: origin + "/search",
          query: { q: "Blue + green" },
        }),
        expect.objectContaining({
          step: 2,
          method: "POST",
          url: origin + "/search",
          json: { count: 2, password: expect.stringMatching(/^<credential-\d+>$/u) },
        }),
      ]),
    });
    expect(JSON.stringify(recorded)).not.toContain("supersecret");
    expect(await action("fetch", { path: "/search?q=Orange" })).toMatchObject({
      status: 200,
      json: { items: [{ title: "Orange" }] },
    });
    await pool.invoke(grant, "browser_close_tab", { ...scope, tabId: observed.tabId });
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

const exerciseLargeProfile = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-large-profile-"));
  const site = "https://example.com";
  const key = digest("account") + "." + digest("policy");
  const store = snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex"));
  const runtime = createRuntime({ profileRoot, executablePath, maxContexts: 1 });
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const visit = async (writes: number) => {
    await runtime.open(key, [site], store);
    const page = await runtime.page(key);
    await page.goto(site);
    return page.evaluate(async (writes) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const opening = indexedDB.open("chats", 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore("messages");
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(opening.error);
      });
      const messages = (mode: IDBTransactionMode) =>
        db.transaction("messages", mode).objectStore("messages");
      if (writes)
        await new Promise<void>((resolve, reject) => {
          const store = messages("readwrite");
          let seed = 1;
          for (let id = 0; id < writes; id++)
            store.put(
              Uint32Array.from({ length: 262_144 }, () => (seed = Math.imul(seed, 48271) + 1)),
              id,
            );
          store.transaction.oncomplete = () => resolve();
          store.transaction.onabort = () => reject(store.transaction.error);
        });
      return new Promise<number>((resolve, reject) => {
        const counting = messages("readonly").count();
        counting.onsuccess = () => resolve(counting.result);
        counting.onerror = () => reject(counting.error);
      });
    }, writes);
  };
  try {
    expect(await visit(60)).toBe(60);
    expect(await runtime.release(key, true)).toBe("saved");
    expect(log).not.toHaveBeenCalled();

    expect(await visit(61)).toBe(61);
    const save = vi.spyOn(store, "save").mockRejectedValue(new Error("cookie=private"));
    await expect(runtime.release(key, true)).rejects.toThrow("Could not save");
    save.mockRestore();
    expect(log.mock.calls).toEqual([["Browser profile save failed (snapshot): Error"]]);
    expect(await readdir(profileRoot)).toEqual(["state"]);

    expect(await visit(0)).toBe(60);
  } finally {
    log.mockRestore();
    await runtime.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};

it.effect("saves a site's storage past 47 MiB and logs why a save failed", () =>
  Effect.promise(exerciseLargeProfile),
);

const exerciseAccounts = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-accounts-"));
  const store = snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex"));
  const runtime = createRuntime({ profileRoot, executablePath, maxContexts: 2 });
  const [a, b, c] = [digest("first"), digest("second"), digest("third")];
  const first = "https://example.com",
    second = "https://example.org";
  const reaches = (page: Page, url: string) =>
    page.evaluate(
      (url) =>
        fetch(url, { mode: "no-cors" }).then(
          () => true,
          () => false,
        ),
      url,
    );
  const stored = (page: Page) =>
    page.evaluate(() => [localStorage.getItem("profile"), document.cookie]);
  try {
    const [root, same] = await Promise.all([
      runtime.open(a, [first], store),
      runtime.open(b, [second], store),
    ]);
    expect(same).toBe(root);
    const one = await runtime.page(a),
      two = await runtime.page(b);
    await Promise.all([one.goto(first), two.goto(second)]);
    expect(await reaches(one, second)).toBe(false);
    expect(await reaches(two, first)).toBe(false);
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
    });
    const downloads: string[] = [];
    one.on("download", (download) => downloads.push(download.url()));
    await one.evaluate(() => {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(["file"]));
      link.download = "file.txt";
      link.click();
    });

    expect(await runtime.release(a, true)).toBe("saved");
    expect(two.isClosed()).toBe(false);
    expect(await two.evaluate(() => document.readyState)).toBe("complete");
    const [directory] = (await readdir(profileRoot)).filter((name) => name.startsWith("browse-"));
    const written = await readdir(join(profileRoot, directory!), { recursive: true });
    expect(written.filter((path) => path.endsWith("file.txt"))).toEqual([]);

    expect(await runtime.open(c, [first], store)).toBe(root);
    const other = await runtime.page(c);
    await other.goto(first);
    expect(await stored(other)).toEqual([null, ""]);
    expect(await reaches(other, second)).toBe(false);
    await runtime.release(c, false);

    await root.close();
    expect(await runtime.open(a, [first], store)).not.toBe(root);
    const reopened = await runtime.page(a);
    await reopened.goto(first);
    expect(await stored(reopened)).toEqual(["one", "managed=first"]);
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
        return [value.key instanceof CryptoKey, value.key.extractable, await value.blob.text()];
      }),
    ).toEqual([true, false, "persisted"]);
    expect(await runtime.release(a, true)).toBe("saved");
    await runtime.release(b, false);
    expect(await readdir(profileRoot)).toEqual(["state"]);
  } finally {
    await runtime.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};

it.effect("keeps accounts in one browser apart and saves each on its own", () =>
  Effect.promise(exerciseAccounts),
);

const exerciseOrganizations = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const stateDirectory = await mkdtemp(join(tmpdir(), "executor-organizations-"));
  const start = () =>
    startBrowserHost({
      executablePath,
      stateDirectory,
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

const exerciseStream = async () => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-viewer-stream-"));
  const secret = randomBytes(32).toString("hex");
  const tenant = {
    organization: "org_stream",
    snapshotKey: randomBytes(32).toString("hex"),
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
  const server = serve(secret, tenant, pool);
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
      pixelRatio: 2,
      codecs: ["vp8"],
    });
    expect(stream.headers.get("content-type")).toBe(viewType);
    const body = stream.body;
    if (!body) throw new Error("Missing media stream");
    expect((await post("signal", { session }, "2")).status).toBe(410);
    finishLoading();
    const event = { type: "scroll", x: 50, y: 50, deltaX: 0, deltaY: 900 };
    expect((await post("input", { session, events: [event] })).status).toBe(200);
    await rendered;
    const events = [{ type: "click", x: 50, y: 50 }];
    expect((await post("input", { session, events })).status).toBe(200);
    const decoder = new TextDecoder();
    let frames = 0;
    let sound = false;
    let streamId: string | undefined;
    let requested = false;
    let resized = false;
    let detailed = false;
    let replacement: string | undefined;
    const receive = (message: { audio?: string; streamId?: string; probe?: number }) => {
      if (message.streamId) streamId = message.streamId;
      if (message.probe)
        void post("signal", { session, answer: { streamId, probe: message.probe } }).catch(
          () => undefined,
        );
      if (message.audio && Buffer.from(message.audio, "base64").some((x) => x !== 0)) sound = true;
    };
    const decode = packets((kind, data) => {
      if (kind === 0) receive(JSON.parse(decoder.decode(data)));
      else if (kind === 3) {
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
      } else if (kind < 3) {
        if (!frames) {
          expect(kind).toBe(1);
          // external: VP8 key frames store the coded dimensions in little-endian words.
          const header = new DataView(data.buffer, data.byteOffset + 4, data.byteLength - 4);
          expect(header.getUint16(6, true) & 0x3fff).toBe(1280);
          expect(header.getUint16(8, true) & 0x3fff).toBe(960);
        }
        frames++;
      }
    });
    await body.pipeTo(
      new WritableStream({
        async write(value) {
          decode(value);
          if (detailed && frames && !requested) {
            expect(streamId).toBeTruthy();
            requested = true;
            const answer = { streamId, width: 2048, height: 1080, pixelRatio: 1 };
            expect((await post("signal", { session, answer }, "2")).status).toBe(410);
            expect((await post("signal", { session, answer })).status).toBe(200);
          }
          if (!replacement && sound && frames >= 4 && resized)
            replacement = (await (await post("open")).json()).session;
        },
      }),
    );
    expect(detailed).toBe(true);
    expect(resized).toBe(true);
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
  try {
    const hook = { subscription: "whk_test", key: randomBytes(32).toString("hex") };
    await expect(
      pool.invoke(declaredGrant(tenant, "app_watch", site), "browser_subscribe", {
        ...scope,
        sources,
        hook,
      }),
    ).rejects.toThrow();
    await expect(
      pool.invoke(grant, "browser_subscribe", {
        ...scope,
        sources: { responsePath: "//other.example/api" },
        hook,
      }),
    ).rejects.toThrow();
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
    if (!notify) throw new Error("No watcher page");
    await notify();
    opening.response.writeHead(204).end();
    const failed = await receive();
    expect(failed.batch.events.map((event) => event.source).sort()).toEqual([
      "dom",
      "notification",
      "response",
      "websocket",
    ]);
    expect(JSON.stringify(failed.batch)).not.toContain("secret");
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
    const viewer = await pool.view(grant, "viewer", "open", {});
    await expect(pool.invoke(grant, "browser_signals", resumed.args)).rejects.toThrow();
    await pool.view(grant, "viewer", "close", { session: viewer.session });
    const afterViewer = await receive();
    expect(afterViewer.batch.gap).toBe(true);
    afterViewer.response.writeHead(204).end();
    await pool.invoke(grant, "browser_unsubscribe", { ...scope, subscription: hook.subscription });
    await expect(pool.invoke(grant, "browser_signals", afterViewer.args)).rejects.toThrow();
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

it.effect("streams a page with moving and sharp pictures and sound to the current viewer", () =>
  Effect.promise(exerciseStream),
);
