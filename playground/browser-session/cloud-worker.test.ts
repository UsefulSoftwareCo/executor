import { createHmac } from "node:crypto";
import { expect, it } from "@effect/vitest";
import { beforeEach, vi } from "vitest";
import { OrganizationBrowser } from "../../apps/hosted/cloud/browser/worker.ts";
import worker from "../../apps/hosted/cloud/browser/worker.ts";

vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
vi.mock("cloudflare:sockets", () => ({ connect: () => undefined }));

const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
const clock = vi.spyOn(Date, "now");
const start = 1_800_000_000_000;
let now = start;
const advance = (ms: number) => void clock.mockReturnValue((now += ms));
beforeEach(() => {
  log.mockClear();
  now = start;
  advance(0);
});

const target = { fetch: async () => new Response() };
const environment = {
  EXECUTOR_BROWSER_SECRET: "s".repeat(32),
  BROWSER_SNAPSHOT_KEY: "a".repeat(64),
  BROWSER_ORIGIN: "https://browser.example.com",
  BROWSERS: { getByName: () => target },
  SNAPSHOTS: {
    head: async () => null,
    get: async () => null,
    put: async () => ({ etag: "v1" }),
    delete: async () => undefined,
    list: async () => ({ objects: [] }),
  },
};

const saved = async () => new Response(null, { status: 204 });
const cloud = (drain = saved, booting: (events: string[]) => void = () => undefined) => {
  const stored = new Map<string, unknown>();
  const events: string[] = [];
  const container = {
    running: false,
    images: { browse: "image" },
    start() {
      container.running = true;
      events.push("start");
    },
    interceptOutboundHttps: async () => void events.push("intercept"),
    setInactivityTimeout: async () => undefined,
    async destroy() {
      container.running = false;
      events.push("destroy");
    },
    getTcpPort: () => ({
      fetch: async (input: Request | string) => {
        const path = new URL(typeof input === "string" ? input : input.url).pathname;
        if (path === "/ready") booting(events);
        if (path === "/ready") return saved();
        events.push(path);
        return path === "/drain" ? drain() : new Response("done");
      },
    }),
  };
  const storage = {
    get: async (key: string) => stored.get(key),
    put: async (key: string, value: unknown) => {
      if (key.startsWith("site:")) events.push("put site");
      stored.set(key, structuredClone(value));
    },
    delete: async (key: string) => stored.delete(key),
    list: async ({ prefix }: { prefix: string }) =>
      new Map([...stored].filter(([key]) => key.startsWith(prefix))),
  };
  const restart = () => {
    let gate: Promise<unknown> = Promise.resolve();
    const resets: unknown[] = [];
    const browser = new OrganizationBrowser(
      {
        container,
        storage,
        exports: { BrowserEgress: () => target },
        blockConcurrencyWhile: (run) => {
          const result = run();
          gate = result.catch((error: unknown) => resets.push(error));
          return result;
        },
      },
      environment,
    );
    const send = async (request: Request) => {
      await gate;
      const { status } = await browser.fetch(request);
      expect(resets).toEqual([]);
      return status;
    };
    return {
      call: (site = "https://example.org/") =>
        send(
          new Request("https://browser.example.com/mcp", {
            method: "POST",
            body: "{}",
            headers: {
              "x-executor-organization": "org",
              "x-executor-app-id": "app_test",
              "x-executor-browser-site": site,
            },
          }),
        ),
      reaches: async (origin: string) =>
        (await send(new Request("https://internal/egress", { headers: { origin } }))) === 204,
      erase: () =>
        send(
          new Request("https://internal/erase", {
            method: "POST",
            headers: { "x-executor-organization": "org" },
            body: JSON.stringify({ scope: "organization" }),
          }),
        ),
    };
  };
  const update = () => stored.set("revision", "older");
  return { container, stored, events, restart, update };
};

it("waits for a new container once and again only after it restarts", async () => {
  let refusals = 2;
  const { container, events, restart } = cloud(saved, (seen) => {
    seen.push("/ready");
    if (refusals-- > 0) throw new Error("Not listening");
  });
  const browser = restart();
  expect(await browser.call()).toBe(200);
  const polls = ["/ready", "/ready", "/ready", "/mcp"];
  expect(events).toEqual(["intercept", "start", "put site", ...polls]);
  events.length = 0;
  expect(await browser.call()).toBe(200);
  expect(events).toEqual(["/mcp"]);
  container.running = false;
  refusals = 2;
  events.length = 0;
  expect(await browser.call()).toBe(200);
  expect(events).toEqual(["intercept", "start", ...polls]);
});

it("replaces a container that answers that it could not drain", async () => {
  const { events, restart, update } = cloud(async () => new Response(null, { status: 503 }));
  await restart().call();
  update();
  events.length = 0;
  expect(await restart().call()).toBe(200);
  expect(events).toEqual(["intercept", "/drain", "destroy", "intercept", "start", "/mcp"]);
  expect(log.mock.calls).toEqual([["Browser container drain failed: 503"]]);
});

it("keeps a container that is still saving, then gives up after a minute", async () => {
  const { container, events, restart, update } = cloud(async () => {
    advance(20_000);
    throw new DOMException("private address", "TimeoutError");
  });
  const browser = restart();
  await browser.call();
  update();
  events.length = 0;
  expect(await browser.call()).toBe(503);
  expect(await browser.call()).toBe(503);
  expect(events).toEqual(["/drain", "/drain"]);
  expect(container.running).toBe(true);
  expect(log).not.toHaveBeenCalled();

  expect(await browser.call()).toBe(200);
  expect(events).toEqual(["/drain", "/drain", "/drain", "destroy", "intercept", "start", "/mcp"]);
  expect(log.mock.calls).toEqual([["Browser container drain abandoned: TimeoutError"]]);
});

it("keeps site access when the object restarts and writes it only to renew it", async () => {
  const { events, restart, stored } = cloud();
  const first = restart();
  await first.call();
  await first.call();
  expect(events).toEqual(["intercept", "start", "put site", "/mcp", "/mcp"]);

  events.length = 0;
  const second = restart();
  expect(await second.reaches("https://example.org")).toBe(true);
  expect(await second.reaches("https://example.net")).toBe(false);
  await second.call();
  await second.call();
  expect(events).toEqual(["intercept", "/mcp", "/mcp"]);

  advance(17 * 60_000);
  await second.call();
  expect(events.filter((event) => event === "put site")).toHaveLength(1);
  advance(20 * 60_000);
  expect(await restart().reaches("https://example.org")).toBe(true);
  advance(12 * 60_000);
  const last = restart();
  expect(await last.reaches("https://example.org")).toBe(false);
  await last.call("https://example.net/");
  expect([...stored.keys()].filter((key) => key.startsWith("site:"))).toHaveLength(1);
});

it("forgets site access with the organization", async () => {
  const { container, restart, stored } = cloud();
  const browser = restart();
  await browser.call();
  expect(await browser.erase()).toBe(204);
  expect(container.running).toBe(false);
  expect(await browser.call()).toBe(410);
  expect([...stored.keys()].filter((key) => key.startsWith("site:"))).toEqual([]);
  expect(await restart().reaches("https://example.org")).toBe(false);
});

it("logs only the kind of a failed request and serves container storage by token", async () => {
  const relayed = (pathname: string, headers: Record<string, string>) =>
    worker.fetch(new Request(environment.BROWSER_ORIGIN + pathname, { method: "POST", headers }), {
      ...environment,
      BROWSERS: {
        getByName: () => ({
          fetch: async () => {
            throw new TypeError("private address");
          },
        }),
      },
    });
  const headers = {
    "x-executor-browser-secret": environment.EXECUTOR_BROWSER_SECRET,
    "x-executor-organization": "org",
  };
  expect((await relayed("/erase", headers)).status).toBe(503);
  expect(log.mock.calls).toEqual([["Browser request failed: TypeError"]]);
  expect((await relayed("/erase", { ...headers, "x-executor-organization": "a/b" })).status).toBe(
    403,
  );
  const token = createHmac("sha256", environment.BROWSER_SNAPSHOT_KEY).update("store:org");
  expect(
    (
      await relayed("/state/org/" + "a".repeat(64), {
        authorization: "Bearer " + token.digest("hex"),
      })
    ).status,
  ).toBe(403);
});
