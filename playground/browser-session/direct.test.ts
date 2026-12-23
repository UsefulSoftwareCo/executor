import { gzipSync } from "node:zlib";
import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { managedBrowserSession } from "../../packages/apps/src/browser.ts";
import { AccountId } from "../../packages/apps/src/contracts/schema.ts";
import { object, string } from "../../packages/apps/src/index.ts";
import { changedCookies, parseCookie } from "../../packages/browser/src/cookies.ts";
import { sendPublic } from "../../packages/browser/src/direct.ts";
import { cookie, scope, site, url } from "./direct-site.ts";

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
