import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { managedBrowserSession } from "../../packages/apps/src/browser.ts";
import { AccountId } from "../../packages/apps/src/contracts/schema.ts";
import { object, string } from "../../packages/apps/src/index.ts";
import { changedCookies, parseCookie } from "../../packages/browser/src/cookies.ts";
import { sendPublic } from "../../packages/browser/src/direct.ts";
import {
  allowsDestination,
  declaredGrant,
  profileGrant,
  type Grant,
} from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { digest, snapshots, type State } from "../../packages/browser/src/state.ts";

const scope = { identity: "managed", target: "headless" };
const url = "https://example.com/";
const cookie = (name: string, value: string, domain: string, path = "/") => ({
  name,
  value,
  domain,
  path,
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax" as const,
});

const site = async (
  answer: (request: IncomingMessage, response: ServerResponse) => void,
  executablePath = "/no/browser/may/start",
) => {
  const seen: { host: string; path: string; headers: IncomingMessage["headers"]; body: string }[] =
    [];
  const server = createServer((incoming, response) => {
    void incoming.toArray().then((chunks) => {
      seen.push({
        host: String(incoming.headers["x-original-host"]),
        path: incoming.url ?? "",
        headers: incoming.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      answer(incoming, response);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server");
  const send: typeof sendPublic = (target, { method, headers, body }, signal) =>
    new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: target.pathname + target.search,
          method,
          headers: { ...headers, "x-original-host": target.host },
          signal,
        },
        resolve,
      );
      outgoing.once("error", reject);
      outgoing.end(body);
    });
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-direct-"));
  const tenant = {
    organization: "local",
    snapshotKey: randomBytes(32).toString("hex"),
    resources: [{ app: "app_site", url, hosts: ["https://api.example.com"] }],
  };
  const options = {
    organization: tenant.organization,
    executablePath,
    profileRoot,
    maxContexts: 1,
    tabMs: 30000,
    send,
  };
  const store = snapshots(join(profileRoot, "state"), tenant.snapshotKey);
  const pool = sessions(createRuntime(options), store, options);
  const grant = profileGrant(declaredGrant(tenant, "app_site", url), "acc_one");
  if (!grant) throw new Error("Missing grant");
  const key =
    digest("acc_one") +
    "." +
    digest(
      JSON.stringify([
        "local",
        "app_site",
        "profile:acc_one",
        ["https://api.example.com", "https://example.com"],
        "https://example.com",
      ]),
    );
  return {
    seen,
    store,
    pool,
    key,
    grant,
    signIn: (cookies: State["cookies"]) =>
      store.save(key, { cookies, origins: [], nativeFiles: [], browserMajor: 146 }),
    call: (input: object) =>
      pool.request(grant, {
        ...scope,
        request: { method: "GET", headers: {}, ...input },
      }),
    async close() {
      await pool.close();
      server.closeAllConnections();
      server.close();
      await rm(profileRoot, { recursive: true, force: true });
    },
  };
};

it("answers with the saved session, keeps renewed cookies and never starts a browser", async () => {
  const web = await site((_, response) => {
    response
      .writeHead(200, {
        "content-type": "application/json",
        "content-encoding": "gzip",
        "set-cookie": ["session=renewed; Domain=example.com; Path=/; Secure; HttpOnly"],
      })
      .end(gzipSync(JSON.stringify({ ok: true })));
  });
  try {
    await web.signIn([
      cookie("session", "first", ".example.com"),
      cookie("other", "elsewhere", ".example.org"),
      cookie("scoped", "admin", ".example.com", "/admin"),
      { ...cookie("old", "expired", ".example.com"), expires: 1 },
    ]);
    const post = {
      url: "https://api.example.com/items?page=1",
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: "Bearer page",
      },
      body: "token=page",
    };
    const reply = await web.call(post);
    expect(reply).toMatchObject({
      response: { status: 200, url: post.url, text: '{"ok":true}' },
    });
    expect(JSON.stringify(reply)).not.toMatch(/renewed|first|set-cookie/u);
    expect(web.seen[0]).toMatchObject({
      host: "api.example.com",
      path: "/items?page=1",
      body: "token=page",
      headers: {
        cookie: "session=first",
        origin: "https://example.com",
        authorization: "Bearer page",
        "user-agent": expect.stringContaining("Chrome/146"),
      },
    });
    await web.call({ url });
    expect(web.seen[1]?.headers.cookie).toBe("session=renewed");
    expect(web.seen[1]?.headers.origin).toBeUndefined();
    expect((await web.store.load(web.key))?.cookies).toHaveLength(4);
  } finally {
    await web.close();
  }
});

it("stays on approved hosts, including after a redirect", async () => {
  const web = await site(({ url: path }, response) => {
    const location =
      path === "/inside" ? "https://api.example.com/landed" : "https://login.example.net/";
    if (path === "/landed") response.end("landed");
    else response.writeHead(302, { location }).end();
  });
  try {
    await web.signIn([cookie("session", "first", ".example.com")]);
    const headers = { authorization: "Bearer page" };
    expect(await web.call({ url: url + "inside", headers })).toMatchObject({
      response: { status: 200, url: "https://api.example.com/landed", text: "landed" },
    });
    expect(web.seen[1]?.headers.authorization).toBeUndefined();
    expect(await web.call({ url: url + "outside" })).toMatchObject({
      response: { status: 302, headers: { location: "https://login.example.net/" } },
    });
    expect(web.seen.map(({ host }) => host)).toEqual([
      "example.com",
      "api.example.com",
      "example.com",
    ]);
    for (const refused of [
      { url: "https://example.org/" },
      { url: "http://example.com/" },
      { url: "https://example.com:8443/" },
      { url, headers: { cookie: "session=forged" } },
      { url, headers: { host: "example.org" } },
    ])
      await expect(web.call(refused)).rejects.toThrow();
    expect(web.seen).toHaveLength(3);
    await expect(
      sendPublic(
        new URL("https://localhost/"),
        { method: "GET", headers: {} },
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("Private address");
  } finally {
    await web.close();
  }
});

it("reads cookies as a browser would", () => {
  const from = new URL("https://app.example.co.uk/client/start");
  expect(parseCookie("a=1=2; Path=/x; Max-Age=60; SameSite=None; Secure", from)).toMatchObject({
    name: "a",
    value: "1=2",
    domain: "app.example.co.uk",
    path: "/x",
    sameSite: "None",
  });
  expect(parseCookie("a=1", from)).toMatchObject({ path: "/client", expires: -1 });
  for (const rejected of [
    "a=1; Domain=co.uk",
    "a=1; Domain=other.co.uk",
    "__Host-a=1; Secure; Path=/; Domain=example.co.uk",
    "=1",
  ])
    expect(parseCookie(rejected, from)).toBeUndefined();
  const saved = { ...cookie("a", "1", ".example.com"), expires: 4e9 };
  const later = (seconds: number) => [{ ...saved, expires: saved.expires + seconds }];
  expect(changedCookies([saved], later(60))).toEqual([]);
  expect(changedCookies([saved], later(9e5))).toHaveLength(1);
});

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

it("sends no session to a declared host of another site", async () => {
  const web = await site((_, response) =>
    response.writeHead(200, { "set-cookie": "tracked=1; Secure" }).end("ok"),
  );
  try {
    await web.signIn([
      cookie("session", "first", ".example.com"),
      cookie("login", "identity", ".example.net"),
    ]);
    const request = { method: "GET", headers: {} };
    const grant = { ...web.grant, origins: [...web.grant.origins, "https://mail.example.net"] };
    const other = { ...grant, hosts: ["https://mail.example.net"] };
    await web.pool.request(other, {
      ...scope,
      request: { ...request, url: "https://mail.example.net/" },
    });
    expect(web.seen[0]?.host).toBe("mail.example.net");
    expect(web.seen[0]?.headers.cookie).toBeUndefined();
    expect((await web.store.load(web.key))?.cookies.map(({ name }) => name)).not.toContain(
      "tracked",
    );
    await web.pool.request(other, { ...scope, request: { ...request, url } });
    expect(web.seen[1]?.headers.cookie).toBe("session=first");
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

it("sends an app's request and checks the reply", async () => {
  const browser = managedBrowserSession({ url });
  const session = {
    account: {
      id: AccountId.make("acc_example"),
      method: "token" as const,
      fields: Schema.decodeUnknownSync(browser.provider.auth.token.fields)({ token: "test" }),
      headers: () => ({}),
      url: String,
    },
    signal: new AbortController().signal,
  };
  const original = globalThis.fetch;
  const sent: unknown[] = [];
  globalThis.fetch = async (target, init) => {
    const incoming = new Request(target, init);
    if (incoming.method !== "POST") return new Response(null, { status: 405 });
    const rpc = await incoming.json();
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    const answer = (result: object) => Response.json({ jsonrpc: "2.0", id: rpc.id, result });
    if (rpc.method === "initialize")
      return answer({
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      });
    sent.push(rpc.params);
    return answer({
      content: [],
      structuredContent: {
        response: { status: 200, url, headers: {}, text: '{"name":"Ada","extra":1}' },
      },
    });
  };
  try {
    const input = { url: url + "api", form: { token: "a b" }, headers: { "X-Id": "1" } };
    expect(await browser.fetchJson(session, input, object({ name: string() }))).toEqual({
      status: 200,
      json: { name: "Ada" },
    });
    expect(sent).toMatchObject([
      {
        name: "browser_request",
        arguments: {
          request: {
            url: url + "api",
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", "x-id": "1" },
            body: "token=a+b",
          },
        },
      },
    ]);
    await expect(
      browser.fetchJson(session, { url }, object({ missing: string() })),
    ).rejects.toThrow("direct request failed");
  } finally {
    globalThis.fetch = original;
  }
});
