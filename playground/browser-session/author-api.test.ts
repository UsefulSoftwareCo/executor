import { EventEmitter } from "node:events";
import { afterEach, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import type { Page } from "playwright";
import {
  BrowserError,
  BrowserExplorationError,
  browserExplorationRouter,
  managedBrowserSession,
  webmcpRouter,
  type BrowserRequest,
} from "../../packages/apps/src/browser.ts";
import { normalizeSite } from "../../packages/apps/src/contracts/browser.ts";
import { AccountId } from "../../packages/apps/src/contracts/schema.ts";
import { declaredOperations, nativeRouter } from "../../packages/apps/src/implementation/router.ts";
import { object, string } from "../../packages/apps/src/index.ts";
import { responseWaits } from "../../packages/browser/src/responses.ts";
import { deliverActivity } from "../../packages/browser/src/watcher-delivery.ts";
import { cookie, site as directSite, url } from "./direct-site.ts";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

interface Call {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}
const refusal = { content: [], isError: true };
const reply = (fields: object) => ({
  content: [],
  structuredContent: { url, tabId: "tab", ok: true, session: "pending", ...fields },
});
const host =
  (answer: (call: Call) => object | Response | Promise<object | Response>): typeof fetch =>
  async (target, init) => {
    const request = new Request(target, init);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const rpc = await request.json();
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    if (rpc.method === "initialize")
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        },
      });
    const result = await answer(rpc.params);
    return result instanceof Response
      ? result
      : Response.json({ jsonrpc: "2.0", id: rpc.id, result });
  };

const browser = managedBrowserSession({ url, watchers: true });
const session = {
  account: {
    id: AccountId.make("acc_one"),
    method: "token" as const,
    fields: Schema.decodeUnknownSync(browser.provider.auth.token.fields)({ token: "test" }),
    headers: () => ({}),
    url: String,
  },
  signal: new AbortController().signal,
};
const context = { signal: session.signal, app: { accounts: { browser: [session.account] } } };
const run = (tools: object, name: string, input: object) => {
  const router = nativeRouter(tools);
  if (router?.kind !== "router") throw new Error("Expected declared tools");
  const operation = declaredOperations(router).find((tool) => tool.name === name)?.operation;
  if (!operation) throw new Error("Missing " + name);
  // oxlint-disable-next-line executor/no-manual-effect-runtime-in-tests -- Vitest's rejects takes a promise
  return Effect.runPromise(operation.run(context as never, input));
};
const named = object({ name: string() });

const throughDirect = async (web: Awaited<ReturnType<typeof directSite>>) => {
  await web.signIn([cookie("session", "first", ".example.com")]);
  globalThis.fetch = host(async (call) => ({
    content: [],
    structuredContent: await web.pool.request(web.grant, call.arguments),
  }));
};

it("returns the exact bytes of a file and reads JSON that starts with a byte order mark", async () => {
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from([0xff, 0xfe, 0, 0x80, 0xe2])]);
  const web = await directSite(({ url: path }, response) =>
    path === "/file.pdf"
      ? response.writeHead(200, { "content-type": "application/pdf" }).end(pdf)
      : response.end('\uFEFF{"name":"Ada"}'),
  );
  try {
    await throughDirect(web);
    const file = await browser.fetchBinary(session, { url: url + "file.pdf" });
    expect(Buffer.from(file.base64, "base64")).toEqual(pdf);
    expect(file).toMatchObject({ status: 200, headers: { "content-type": "application/pdf" } });
    expect(file).not.toHaveProperty("text");
    expect(await browser.fetch(session, { url })).toMatchObject({ text: '{"name":"Ada"}' });
    expect(await browser.fetchJson(session, { url }, named)).toEqual({
      status: 200,
      json: { name: "Ada" },
    });
  } finally {
    await web.close();
  }
});

it("limits bodies by bytes, keeps the largest file within a reply and accepts any header name", async () => {
  const largest = Buffer.alloc(3 * 1024 * 1024, 0xff);
  const web = await directSite((_, response) => response.end(largest));
  try {
    await web.signIn([cookie("session", "first", ".example.com")]);
    const answered = await web.call({ url, binary: true, headers: { "x_api.key~1": "k" } });
    expect(web.seen[0]?.headers["x_api.key~1"]).toBe("k");
    expect(Buffer.byteLength(JSON.stringify(answered))).toBeLessThan(5 * 1024 * 1024);
    await web.call({ url, method: "POST", body: "x".repeat(128 * 1024) });
    await expect(
      web.call({ url, method: "POST", body: "é".repeat(64 * 1024) + "x" }),
    ).rejects.toThrow("Request body exceeds 128 KiB");
    for (const name of ["Cookie", "x key", "x:key", "x\nkey", ""])
      await expect(web.call({ url, headers: { [name]: "k" } })).rejects.toThrow();
    expect(web.seen).toHaveLength(2);
  } finally {
    await web.close();
  }
});

it("rejects a request with two bodies before sending it", async () => {
  let calls = 0;
  globalThis.fetch = host(() => {
    calls++;
    return refusal;
  });
  // @ts-expect-error A request takes one body.
  const both: BrowserRequest = { url, form: { a: "1" }, json: { a: 1 } };
  for (const send of [browser.fetch, browser.fetchBinary]) {
    const pending = send(session, both);
    await expect(pending).rejects.toThrow(TypeError);
  }
  await expect(browser.fetchJson(session, both, named)).rejects.toThrow("Pass only one of");
  expect(calls).toBe(0);
});

it("sends page JSON as the wire's body and reports the status of an unexpected reply", async () => {
  const sent: unknown[] = [];
  globalThis.fetch = host(({ name, arguments: args }) => {
    if (name === "browser_request")
      return reply({ response: { status: 401, url, headers: {}, text: "Sign in" } });
    if (args.action === "fetch") sent.push(args);
    return reply({ value: { status: 401, json: { error: "signed_out" } } });
  });
  const inPage = (json?: { id: number }) =>
    browser.withPage(session, url, (page) =>
      page.fetchJson({ path: "/api", ...(json ? { json } : {}) }, named),
    );
  const expected = { _tag: "BrowserError", status: 401, message: expect.stringContaining("401") };
  await expect(inPage({ id: 1 })).rejects.toMatchObject({ ...expected, step: "evaluate" });
  await expect(inPage()).rejects.toMatchObject(expected);
  expect(sent).toEqual([
    { tabId: "tab", action: "fetch", path: "/api", method: "POST", body: { id: 1 } },
    { tabId: "tab", action: "fetch", path: "/api", method: "GET" },
  ]);
  await expect(browser.fetchJson(session, { url }, named)).rejects.toMatchObject({
    ...expected,
    step: "request",
  });
});

it("starts every exploration call in a fresh page and records only for requests", async () => {
  const router = nativeRouter(browserExplorationRouter(browser));
  if (router?.kind !== "router") throw new Error("Expected declared tools");
  const names = declaredOperations(router)
    .map(({ name }) => name)
    .filter((name) => name !== "profiles");
  const opened: unknown[] = [];
  globalThis.fetch = host(({ name, arguments: args }) => {
    if (name === "browser_open_tab") opened.push(args);
    return reply({});
  });
  expect(names).toContain("snapshot");
  for (const name of names)
    await run(browserExplorationRouter(browser), name, { profileId: "acc_one" }).catch(
      () => undefined,
    );
  expect(opened).toEqual(
    names.map((name) => ({
      url,
      fresh: true,
      ...(["network", "observe"].includes(name) ? { observeNetwork: true } : {}),
    })),
  );
});

it("keeps a successful result when close fails and sends each batch only once", async () => {
  const calls: string[] = [];
  globalThis.fetch = host(({ name }) => {
    calls.push(name);
    return name === "browser_close_tab" ? refusal : reply({ value: {} });
  });
  const outcome = await browser.withPageResult(session, url, async (page) => {
    await page.steps([
      { action: "click", selector: "#submit" },
      { action: "wait", selector: "#done" },
    ]);
    return { messageId: "123" };
  });
  expect(outcome).toEqual({ result: { messageId: "123" }, session: "unconfirmed" });
  expect(calls).toEqual(["browser_open_tab", "browser_action", "browser_close_tab"]);
});

it("waits for a response after its trigger and reports a busy profile", async () => {
  const calls: unknown[] = [];
  let polls = 0;
  let busy = false;
  globalThis.fetch = host(({ arguments: { action, keepWarm } }) => {
    calls.push(action ?? keepWarm ?? "open");
    if (busy) return { ...refusal, structuredContent: { busy } };
    if (action === "response-read") polls++;
    const read = polls > 1 ? { status: 200, json: { name: "1", other: true } } : { pending: true };
    return reply({
      value: action === "response-start" ? "wait" : action === "response-read" ? read : true,
    });
  });
  const load = () =>
    browser.withPage(session, url, (page) =>
      page.waitForResponse({ path: "/items" }, named, () => page.click("#load")),
    );
  expect(await load()).toEqual({ status: 200, json: { name: "1" } });
  expect(calls).toEqual([
    "open",
    "response-start",
    "click",
    "response-read",
    "response-read",
    true,
  ]);
  calls.length = 0;
  await expect(
    browser.withPage(session, url, () => Promise.reject(new Error("handler"))),
  ).rejects.toThrow("handler");
  expect(calls).toEqual(["open", "reload"]);
  busy = true;
  await expect(load()).rejects.toMatchObject({
    busy: true,
    message: expect.stringContaining("Other calls are still using this browser profile"),
  });
});

it("reports an unreachable browser as the step that failed", async () => {
  const down = async (): Promise<Response> => {
    throw new TypeError("offline");
  };
  globalThis.fetch = down;
  const unseen = { ...session, account: { ...session.account, id: AccountId.make("acc_new") } };
  await expect(browser.fetch(unseen, { url })).rejects.toEqual(
    new BrowserError({ step: "connect" }),
  );
  globalThis.fetch = host(down);
  await expect(browser.fetch(session, { url })).rejects.toEqual(
    new BrowserError({ step: "request" }),
  );
  await expect(browser.withPage(session, url, async () => 1)).rejects.toEqual(
    new BrowserError({ step: "open" }),
  );
  globalThis.fetch = host((call) => (call.name === "browser_action" ? down() : reply({})));
  await expect(browser.withPage(session, url, (page) => page.click("#a"))).rejects.toEqual(
    new BrowserError({ step: "evaluate" }),
  );
  globalThis.fetch = host(() => new Response(null, { status: 401 }));
  await expect(browser.fetch(session, { url })).rejects.toMatchObject({ _tag: "ProviderError" });
});

it("counts steps from one and tells a busy profile from a failed page", async () => {
  const router = browserExplorationRouter(browser);
  const steps = [{ action: "wait", selector: "#a" }] as const;
  const explore = () => run(router, "snapshot", { profileId: "acc_one", steps });
  let value: object = { failed: 0, refused: false };
  globalThis.fetch = host(() => reply({ value }));
  expect(await browser.withPage(session, url, (page) => page.steps(steps))).toEqual({
    failed: 1,
    refused: false,
  });
  await expect(explore()).rejects.toEqual(new BrowserExplorationError({ reason: "step", step: 1 }));
  const save = { role: "button", name: "Save", selector: ":root > :nth-child(2)" };
  value = {
    failed: 0,
    refused: false,
    problem: { cause: "none", matches: 0, closest: [save, { ...save, selector: "x".repeat(500) }] },
  };
  await expect(explore()).rejects.toMatchObject({
    reason: "step",
    message:
      'Step 1 failed: its selector matches nothing. Closest: button "Save" :root > :nth-child(2). Earlier actions may have completed. Check the site before replaying.',
  });
  value = { changes: [{ added: [save], removed: [], truncated: false }] };
  expect(await run(router, "changes", { profileId: "acc_one", steps })).toEqual({
    profileId: "acc_one",
    changes: [{ step: 1, added: [save], removed: [], truncated: false }],
  });
  value = { failed: 0, refused: true };
  await expect(explore()).rejects.toMatchObject({
    reason: "refused",
    step: 1,
    message: expect.stringMatching(/^Step 1 .*not a text field/u),
  });
  value = {};
  expect(await browser.withPage(session, url, (page) => page.steps(steps))).toEqual({});
  globalThis.fetch = host(() => ({ ...refusal, structuredContent: { busy: true } }));
  await expect(explore()).rejects.toMatchObject({
    reason: "busy",
    message: expect.stringContaining("Other calls are still using this browser profile"),
  });
  globalThis.fetch = host(() => refusal);
  await expect(explore()).rejects.toMatchObject({ reason: "page" });
});

it("reads storage from a freshly loaded page when asked", async () => {
  const opened: unknown[] = [];
  globalThis.fetch = host(({ name, arguments: args }) => {
    if (name === "browser_storage") return reply({ saved: false });
    if (name === "browser_open_tab") opened.push(args);
    return reply({ value: { matched: true, data: ["token"] } });
  });
  expect(await browser.storage(session, "key", { fresh: true })).toBe("token");
  expect(await browser.storage(session, "key")).toBe("token");
  expect(opened).toEqual([{ url, fresh: true }, { url }]);
});

const waiting = () => {
  const page = Object.assign(new EventEmitter(), { mainFrame: () => undefined });
  const waits = responseWaits(page as unknown as Page, "https://example.com", () => true);
  return { page, waits };
};

it("frees a response wait that ran out of time or whose trigger failed", async () => {
  const { page, waits } = waiting();
  globalThis.fetch = host(async ({ arguments: { action, match, wait, ms, last } }) => {
    if (action === "response-start") return reply({ value: waits.start(match) });
    if (action === "response-read")
      return reply({ value: await waits.read(wait, Number(ms), last === true) });
    return reply({});
  });
  await browser.withPage(session, url, async ({ waitForResponse }) => {
    const wait = (trigger: () => Promise<void>) =>
      waitForResponse({ path: "/items", timeoutMs: 1 }, named, trigger);
    for (const _ of Array.from({ length: 17 }))
      await expect(wait(async () => undefined)).rejects.toMatchObject({ step: "evaluate" });
    expect(page.listenerCount("request")).toBe(0);
    await expect(wait(() => Promise.reject(new Error("trigger")))).rejects.toThrow("trigger");
    expect(page.listenerCount("request")).toBe(0);
  });
});

it("drops the oldest wait of a client that never frees one", async () => {
  const { waits } = waiting();
  const ids = Array.from({ length: 17 }, () => waits.start({ path: "/items" }));
  await expect(waits.read(ids[0], 0)).rejects.toThrow("Unknown response wait");
  expect(await waits.read(ids[1], 0)).toEqual({ pending: true });
  expect(await waits.read(ids[16], 0)).toEqual({ pending: true });
});

it("calls a reviewed WebMCP tool on the chosen profile only", async () => {
  const calls: unknown[] = [];
  globalThis.fetch = host(({ name, arguments: args }) => {
    if (name === "browser_action") calls.push(args);
    return reply({ value: { name: "Ada", other: true } });
  });
  const tool = { name: "site_lookup", description: "Look up", input: named, output: named };
  const tools = webmcpRouter(browser, { lookup: tool });
  const lookup = (profileId: string) =>
    run(tools, "lookup", { profileId, arguments: { name: "a" } });
  const router = nativeRouter(tools);
  if (router?.kind !== "router") throw new Error("Expected declared tools");
  expect(declaredOperations(router).map(({ name }) => name)).toEqual(["lookup"]);
  expect(await lookup("acc_one")).toEqual({ name: "Ada" });
  expect(calls).toEqual([
    { tabId: "tab", action: "webmcp-call", name: "site_lookup", arguments: { name: "a" } },
  ]);
  await expect(lookup("acc_two")).rejects.toMatchObject({
    step: "profile",
    message: expect.stringContaining("No linked browser profile"),
  });
  expect(calls).toHaveLength(1);
});

it("registers a Watcher and handles each signed delivery once", async () => {
  const activities: object[] = [];
  const monitor = browser.watcher("browser", { selector: "#inbox" }, async (_, activity) => {
    activities.push({ ...activity, page: await activity.snapshot() });
  });
  const input = { subscriptionId: "whk_one", secret: "hook-secret", account: session.account };
  const events = [{ id: "event", source: "dom" as const, occurredAt: 1 }];
  const deliveries: Request[] = [];
  let delivery: ReturnType<typeof deliverActivity> | undefined;
  const subscribed: unknown[] = [];
  const managed = host(({ name, arguments: args }) => {
    if (name === "browser_subscribe") {
      subscribed.push(args);
      return reply({ subscribed: true });
    }
    if (name === "browser_unsubscribe") return reply({ stopped: true });
    if (name === "browser_observe_snapshot")
      return delivery?.canInspect(args.nonce)
        ? reply({ snapshot: { nodes: [], truncated: false } })
        : refusal;
    try {
      return reply(delivery?.claim(args.nonce) ?? {});
    } catch {
      return refusal;
    }
  });
  const ctx = { signal: session.signal };
  let delivered!: (status: number) => void;
  const answered = new Promise<number>((resolve) => {
    delivered = resolve;
  });
  globalThis.fetch = async (target, init) => {
    const request = new Request(target, init);
    if (!request.url.startsWith("https://executor.example/")) return managed(request);
    deliveries.push(request.clone());
    const response = await monitor.handle(ctx, { ...input, request });
    delivered(response.status);
    return response;
  };
  expect(await monitor.register(ctx, input)).toEqual({ executorBrowserWatcher: "v1" });
  const { hook, sources } = Schema.decodeUnknownSync(
    Schema.Struct({
      hook: Schema.Struct({ subscription: Schema.String, key: Schema.String }),
      sources: Schema.Unknown,
    }),
  )(subscribed[0]);
  expect(sources).toEqual({ selector: "#inbox" });
  expect(hook.key).not.toContain(input.secret);
  delivery = deliverActivity(
    { origin: "https://executor.example" },
    "app_site",
    hook,
    {
      sources: "",
      onActivity: () => undefined,
      read: () => ({ events, cursor: "internal", gap: false }),
    },
    () => true,
    () => undefined,
  );
  try {
    expect(await answered).toBe(204);
    expect(activities).toEqual([
      {
        events,
        gap: true,
        profileId: "acc_one",
        snapshot: expect.any(Function),
        page: { nodes: [], truncated: false },
      },
    ]);
    const [first] = deliveries;
    if (!first) throw new Error("Missing delivery");
    const nonce = await first.text();
    const signature = first.headers.get("x-executor-watcher") ?? "";
    const send = (body: string, header: string) =>
      monitor.handle(ctx, {
        ...input,
        request: new Request(first.url, {
          method: "POST",
          body,
          headers: { "x-executor-watcher": header },
        }),
      });
    expect((await send(nonce, "0".repeat(64))).status).toBe(403);
    expect((await send(nonce, "invalid")).status).toBe(403);
    expect((await send("00000000-0000-4000-8000-000000000000", signature)).status).toBe(403);
    await expect(send(nonce, signature)).rejects.toMatchObject({ _tag: "BrowserError" });
    expect(activities).toHaveLength(1);
    await monitor.unregister(ctx, input);
  } finally {
    delivery.close();
  }
});

it("accepts only hosts a browser can reach by name", () => {
  const start = "https://example.com/";
  const hosts = ["https://*.xn--e1afmkfd.com", "https://*.example.xn--p1ai"];
  expect(normalizeSite({ url: start, hosts }).hosts).toEqual([...hosts].sort());
  for (const host of [
    "https://cdn.localhost",
    "https://*.cdn.localhost",
    "https://*.localhost",
    "https://localhost",
    "https://a.*.example.com",
    "http://example.org",
  ])
    expect(() => normalizeSite({ url: start, hosts: [host] })).toThrow("hosts such as");
});
