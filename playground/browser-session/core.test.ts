import { packets, viewType } from "../../packages/ui/src/implementation/dashboard/browser-view.ts";
import {
  eraseSnapshots,
  snapshotRequest,
  snapshotTarget,
  type SnapshotBucket,
} from "../../apps/hosted/cloud/browser/snapshots.ts";
import { viewport } from "../../packages/browser/src/interactive.ts";
import { publicAddresses } from "../../packages/browser/src/proxy.ts";
import { adaptiveRate, videoBudget } from "../../packages/browser/src/pixels.ts";
import { cropPng } from "../../packages/browser/src/png.ts";
import { cropAround, pixelRegions } from "../../packages/browser/src/regions.ts";
import { liveStream, streamControls } from "../../packages/browser/src/stream.ts";
import { viewerInputs } from "../../packages/ui/src/implementation/dashboard/browser-stream.ts";
import {
  browserExplorationRouter,
  managedBrowserSession,
} from "../../packages/apps/src/browser.ts";
import { AccountId } from "../../packages/apps/src/contracts/schema.ts";
import { declaredOperations, nativeRouter } from "../../packages/apps/src/implementation/router.ts";
import { object, string } from "../../packages/apps/src/index.ts";

import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { deflateSync, inflateRawSync, inflateSync } from "node:zlib";
import { lookup } from "node:dns/promises";
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import type { Page } from "playwright";
import { Effect, Schema } from "effect";
import { withoutHelp, DeclaredProvider } from "../../packages/apps/src/contracts/host.ts";
import {
  browserSite,
  BrowserViewerAction,
  ProviderDefinition,
} from "../../packages/sdk/src/contracts/provider.ts";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  viewerRequest,
  viewerProfile,
} from "../../packages/sdk/src/implementation/browser-viewer.ts";
import { ProviderId } from "../../packages/sdk/src/contracts/shared.ts";
import { declaredGrant } from "../../packages/browser/src/policy.ts";
import { captureFiles, snapshots, digest } from "../../packages/browser/src/state.ts";
import { ProfileBusy, turns } from "../../packages/browser/src/turns.ts";

import {
  BrowserPolicy,
  normalizeSite,
  siteDeclaration,
} from "../../packages/apps/src/contracts/browser.ts";

it("serves waiting calls in arrival order and drops callers that leave or run out of time", async () => {
  const lanes = turns();
  const order: string[] = [];
  let holder: string | undefined = "running";
  const free = () => {
    holder = undefined;
    lanes.wake("profile");
  };
  const lease = (name: string, limit: { ms: number; signal?: AbortSignal }) =>
    lanes.whenFree("profile", limit, async () => {
      if (holder) return undefined;
      holder = name;
      order.push(name);
      return name;
    });
  const caller = new AbortController();
  const first = lease("first", { ms: 5000 });
  const gone = expect(lease("gone", { ms: 5000, signal: caller.signal })).rejects.toThrow(
    ProfileBusy,
  );
  const late = expect(lease("late", { ms: 30 })).rejects.toThrow("Profile still in use");
  const last = lease("last", { ms: 5000 });
  await late;
  caller.abort();
  await gone;
  expect(order).toEqual([]);
  free();
  const arriving = lease("arriving", { ms: 5000 });
  await first;
  free();
  await last;
  free();
  await arriving;
  expect(order).toEqual(["first", "last", "arriving"]);
  await expect(
    lanes.whenFree("other", { ms: 5000 }, async () => {
      throw new Error("Unavailable");
    }),
  ).rejects.toThrow("Unavailable");
  expect(lanes.held("other")).toBe(false);
});

it("normalizes a single browser URL", () => {
  const options = { url: "https://example.org/" };
  const web = Schema.decodeUnknownSync(BrowserPolicy)(normalizeSite(options));
  expect(siteDeclaration(web)).toBe(options.url);
  expect(() => normalizeSite({ ...options, url: "https://*.example.org/" })).toThrow();
  const browser = managedBrowserSession({ url: "https://example.org" });
  expect(browser.url).toBe(options.url);
  expect(siteDeclaration(normalizeSite({ url: browser.url }))).toBe(browser.url);
  expect(browserExplorationRouter(browser)).toBeDefined();
});

const policy = {
  url: "https://example.org/",
  watchers: false,
};
const provider = (name: string, label: string, browser = policy) =>
  Schema.decodeUnknownSync(ProviderDefinition)(
    Schema.decodeUnknownSync(DeclaredProvider)({
      name,
      browser,
      hosts: ["browser.executor.invalid"],
      auth: { token: { type: "secrets", label, fields: { type: "object" } } },
    }),
  );

it.effect("binds access to the site policy and linked app profile independently of labels", () =>
  Effect.sync(() => {
    const definition = provider("Inbox", "Sign in");
    const renamed = provider("New name", "Open");
    expect(withoutHelp(renamed)).toEqual(withoutHelp(definition));
    expect(withoutHelp(provider("Inbox", "Sign in", { ...policy, watchers: true }))).not.toEqual(
      withoutHelp(definition),
    );
    const site = browserSite(renamed);
    if (!site) throw new Error("Missing browser policy");
    const grant = declaredGrant(
      { organization: "org", snapshotKey: "a".repeat(64) },
      "app_test",
      site,
    );
    expect(grant.origins).toEqual(["https://example.org"]);
    expect(() =>
      provider("Inbox", "Open", { ...policy, url: "https://example.org/?token=1" }),
    ).toThrow();
    const id = ProviderId.make("prv_" + "a".repeat(64));
    const slot = { scope: "app", cardinality: "many", provider: id, definition } as const;
    const select = (profile: string, requirement: string, linked: string) =>
      viewerProfile({ browser: slot }, profile, [{ requirement, id: "acc_1", provider: linked }]);
    expect(select("acc_1", "browser", id)).toEqual({ site, profile: "acc_1" });
    expect(select("acc_2", "browser", id)).toBeUndefined();
    expect(select("acc_1", "other", id)).toBeUndefined();
    expect(select("acc_1", "browser", "wrong")).toBeUndefined();
    for (const action of ["profiles", "available"])
      expect(Schema.is(BrowserViewerAction)(action)).toBe(false);
  }),
);

it.effect(
  "recovers encrypted writes after restart and refuses stale or conflicting snapshots",
  () =>
    Effect.promise(async () => {
      const dir = await mkdtemp(join(tmpdir(), "browser-checkpoint-"));
      const key = randomBytes(32).toString("hex");
      const id = digest("profile");
      let mode: "offline" | "online" | "conflict" | "lost" | "deleted" = "offline";
      let stored: Uint8Array | undefined;
      let writes = 0;
      const store = () =>
        snapshots(dir, key, {
          url: "https://storage.invalid",
          secret: "test",
          send: async (request) => {
            if (mode === "deleted") return new Response(null, { status: 410 });
            if (request.method === "PUT") {
              writes++;
              if (mode === "offline") return new Response(null, { status: 503 });
              if (mode === "conflict") return new Response(null, { status: 412 });
              stored = new Uint8Array(await request.arrayBuffer());
              if (mode === "lost") {
                mode = "conflict";
                throw new Error("Response lost");
              }
              return new Response(null, { status: 204, headers: { "x-snapshot-version": "v1" } });
            }
            return stored
              ? new Response(new Uint8Array(stored), { headers: { "x-snapshot-version": "v1" } })
              : new Response(null, { status: 404 });
          },
        });
      const state = {
        cookies: [],
        origins: [
          {
            origin: "https://example.org",
            localStorage: [{ name: "name", value: "private-value" }],
          },
        ],
        nativeFiles: [],
      };
      try {
        await expect(store().save(id, state)).rejects.toThrow();
        expect(writes).toBe(3);
        const files = await readdir(dir);
        expect(files).toHaveLength(1);
        expect((await readFile(join(dir, files[0]!))).includes("private-value")).toBe(false);
        mode = "conflict";
        await expect(store().load(id)).rejects.toThrow();
        mode = "online";
        expect(await store().load(id)).toEqual(state);
        expect(await readdir(dir)).toEqual([]);
        const active = store();
        await active.load(id);
        mode = "lost";
        await active.save(id, state);
        expect(await readdir(dir)).toEqual([]);
        expect(await active.load(id)).toEqual(state);
        mode = "offline";
        await expect(active.save(id, state)).rejects.toThrow();
        mode = "deleted";
        await expect(store().load(id)).rejects.toThrow("Deleted");
        expect(await readdir(dir)).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }),
);

interface ToolCall {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}
const mcpHost =
  (answer: (call: ToolCall) => object): typeof fetch =>
  async (target, init) => {
    const request = new Request(target, init);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const rpc = await request.json();
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    const result =
      rpc.method === "initialize"
        ? {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1" },
          }
        : answer(rpc.params);
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
  };
const tabReply = (fields: object) => ({
  content: [],
  structuredContent: {
    url: policy.url,
    tabId: "tab",
    target: "headless",
    vaultId: "managed",
    ok: true,
    ...fields,
  },
});
const linkedSession = (browser: ReturnType<typeof managedBrowserSession>) => ({
  account: {
    id: AccountId.make("acc_example"),
    method: "token" as const,
    fields: Schema.decodeUnknownSync(browser.provider.auth.token.fields)({ token: "test" }),
    headers: () => ({}),
    url: String,
  },
  signal: new AbortController().signal,
});

it.effect("opens a fresh tab for every exploration call", () =>
  Effect.gen(function* () {
    const original = globalThis.fetch;
    const browser = managedBrowserSession(policy);
    const { account, signal } = linkedSession(browser);
    const router = nativeRouter(browserExplorationRouter(browser));
    if (router?.kind !== "router") throw new Error("Expected declared tools");
    const tools = declaredOperations(router).filter(({ name }) => name !== "profiles");
    const opened: unknown[] = [];
    globalThis.fetch = mcpHost((call) => {
      if (call.name === "browser_open_tab") opened.push(call.arguments.observeNetwork);
      return tabReply({});
    });
    try {
      expect(tools.map(({ name }) => name)).toContain("snapshot");
      for (const { operation } of tools)
        yield* Effect.exit(
          operation.run({ signal, app: { accounts: { browser: [account] } } } as never, {
            profileId: account.id,
          }),
        );
      expect(opened).toEqual(tools.map(() => true));
    } finally {
      globalThis.fetch = original;
    }
  }),
);

it.effect("keeps a successful result when close fails and sends each batch only once", () =>
  Effect.promise(async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    const url = policy.url;
    const browser = managedBrowserSession(policy);
    const session = linkedSession(browser);
    globalThis.fetch = mcpHost((params) => {
      calls.push(params.name);
      if (params.name === "browser_close_tab") return { content: [], isError: true };
      return tabReply({ value: {} });
    });
    try {
      const outcome = await browser.withPageResult(session, url, async (page) => {
        await page.steps([
          { action: "click", selector: "#submit" },
          { action: "wait", selector: "#done" },
        ]);
        return { messageId: "123" };
      });
      expect(outcome).toEqual({ result: { messageId: "123" }, session: "unconfirmed" });
      expect(calls).toEqual(["browser_open_tab", "browser_action", "browser_close_tab"]);
    } finally {
      globalThis.fetch = original;
    }
  }),
);

it.effect("waits for a response after its trigger and reports a busy profile", () =>
  Effect.promise(async () => {
    const original = globalThis.fetch;
    const browser = managedBrowserSession(policy);
    const session = linkedSession(browser);
    const calls: unknown[] = [];
    let polls = 0;
    let busy = false;
    globalThis.fetch = mcpHost((params) => {
      const { action, keepWarm } = params.arguments;
      calls.push(action ?? keepWarm ?? "open");
      if (busy) return { content: [], isError: true, structuredContent: { busy } };
      if (action === "response-read") polls++;
      const reply = polls > 1 ? { status: 200, json: { id: "1", other: true } } : { pending: true };
      return tabReply({
        session: "pending",
        value: action === "response-start" ? "wait" : action === "response-read" ? reply : true,
      });
    });
    const load = () =>
      browser.withPage(session, policy.url, (page) =>
        page.waitForResponse({ path: "/items" }, object({ id: string() }), () =>
          page.click("#load"),
        ),
      );
    try {
      expect(await load()).toEqual({ status: 200, json: { id: "1" } });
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
        browser.withPage(session, policy.url, () => Promise.reject(new Error("handler"))),
      ).rejects.toThrow("handler");
      expect(calls).toEqual(["open", "reload"]);
      busy = true;
      await expect(load()).rejects.toMatchObject({
        busy: true,
        message: expect.stringContaining("still in use"),
      });
    } finally {
      globalThis.fetch = original;
    }
  }),
);

it.effect("binds the viewer to the host session and discards app-supplied routing headers", () =>
  Effect.gen(function* () {
    const original = globalThis.fetch;
    const secret = randomBytes(32).toString("hex");
    const settings = { url: "https://relay.invalid/mcp", secret };
    const app = "app_test";
    const target = { app, site: policy.url, profile: "acc_1" };
    const session = "dashboard";
    try {
      for (const scope of [
        { organization: "local", ...target },
        { organization: "org", user: "alice", ...target },
      ] as const) {
        const received: Headers[] = [];
        globalThis.fetch = async (input, init) => {
          const request = new Request(input, init);
          received.push(request.headers);
          if (received.length === 2) return Response.json({ ok: true });
          if (received.length === 3) return new Response("internal detail", { status: 409 });
          return new Response(Uint8Array.of(0, 255, 128), {
            headers: { "content-type": viewType },
          });
        };
        const send = (body: string) =>
          viewerRequest(
            settings,
            scope,
            "stream",
            session,
            HttpServerRequest.fromWeb(
              new Request("https://dashboard.invalid/", {
                method: "POST",
                body,
                headers: {
                  authorization: "forged",
                  cookie: "forged",
                  "x-executor-organization": "another",
                  "x-executor-app-id": "app_other",
                  "x-executor-browser-site": "forged",
                },
              }),
            ),
          );
        expect((yield* send("x".repeat(131073))).status).toBe(413);
        expect(received).toHaveLength(0);
        const stream = HttpServerResponse.toWeb(yield* send(JSON.stringify({ codecs: ["vp8"] })));
        expect(stream.headers.get("content-type")).toBe(viewType);
        expect(new Uint8Array(yield* Effect.promise(() => stream.arrayBuffer()))).toEqual(
          Uint8Array.of(0, 255, 128),
        );
        const answer = HttpServerResponse.toWeb(yield* send("{}"));
        expect(answer.headers.get("content-type")).toBe("application/json");
        expect(answer.headers.get("cache-control")).toBe("no-store");
        expect(yield* Effect.promise(() => answer.json())).toEqual({ ok: true });
        const refusal = HttpServerResponse.toWeb(yield* send("{}"));
        expect(refusal.status).toBe(409);
        expect(yield* Effect.promise(() => refusal.text())).toBe("");
        const headers = received[0]!;
        const owner =
          "user" in scope ? [scope.organization, scope.user, app, session] : [app, session];
        expect(headers.get("x-executor-viewer-owner")).toBe(
          createHmac("sha256", secret).update(JSON.stringify(owner)).digest("hex"),
        );
        expect(headers.get("x-executor-app-id")).toBe(app);
        expect(headers.get("x-executor-organization")).toBe(scope.organization);
        expect(headers.get("x-executor-browser-site")).toBe(policy.url);
        for (const name of ["authorization", "cookie"]) expect(headers.has(name)).toBe(false);
      }
    } finally {
      globalThis.fetch = original;
    }
  }),
);

it.effect("keeps wheel bursts ahead of clicks and keys on both viewer transports", () =>
  Effect.promise(async () => {
    const scroll = { type: "scroll", x: 90, y: 70, deltaX: 0, deltaY: 8 } as const;
    const click = { type: "click", x: 90, y: 70 } as const;
    const key = { type: "key", key: "Enter" } as const;
    for (const peer of [true, false]) {
      let release!: () => void;
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const delivered: unknown[] = [];
      const receive = async (event: unknown) => {
        delivered.push(event);
        await gate;
        if (event === key) finish();
      };
      let closed = false;
      const channel = streamControls(
        () => !closed,
        receive,
        receive,
        () => {
          closed = true;
          finish();
        },
      );
      const send = viewerInputs(
        (event) => {
          if (peer) channel(event);
          return peer;
        },
        async (events) => {
          for (const event of events) await receive(event);
        },
      );
      for (let i = 0; i < 160; i++) send(scroll);
      send({ ...scroll, x: 130 });
      send(click);
      send({ ...scroll, deltaY: -24 });
      send(key);
      expect(delivered).toHaveLength(peer ? 3 : 1);
      release();
      await done;
      const immediate = peer ? 3 : 1;
      expect(delivered).toEqual([
        ...Array.from({ length: immediate }, () => scroll),
        { ...scroll, deltaY: (160 - immediate) * 8 },
        { ...scroll, x: 130 },
        click,
        { ...scroll, deltaY: -24 },
        key,
      ]);
      expect(closed).toBe(false);
    }
  }),
);

it("sends the whole mouse path without one request per movement", async () => {
  const move = (x: number) => ({ type: "move", x, y: 5.25 }) as const;
  const moves = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, index) => move(from + index));
  const press = { type: "press", x: 9, y: 5, clicks: 1 } as const;
  const posted: unknown[] = [];
  const send = viewerInputs(
    () => false,
    async (events) => void posted.push(events),
  );
  for (const event of moves(0, 60)) send(event);
  expect(posted).toEqual([]);
  send(press);
  expect(posted).toEqual([[...moves(29, 60), press]]);

  const hovered: unknown[] = [];
  const hover = viewerInputs(
    () => false,
    async (events) => void hovered.push(events),
    () => true,
  );
  hover(move(1));
  expect(hovered).toEqual([[move(1)]]);

  const relayed: unknown[] = [];
  const pressed = await new Promise<number>((resolve) => {
    const control = streamControls(
      () => true,
      async (event) => void relayed.push(event),
      async () => resolve(relayed.length),
      () => undefined,
    );
    for (const event of moves(0, 200)) control(event);
    control(press);
  });
  expect(pressed).toBe(32);
  expect(relayed).toEqual([...moves(0, 16), ...moves(184, 200)]);
});

it("connects over IPv6 and never to a private address", async () => {
  const answers = (...addresses: string[]) =>
    vi
      .mocked(lookup)
      .mockResolvedValueOnce(
        addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })) as never,
      );
  const usable = async () =>
    (await publicAddresses("site.example", false)).addresses.map(({ address }) => address);
  answers("2606:4700::1", "104.16.0.1");
  expect(await usable()).toEqual(["2606:4700::1", "104.16.0.1"]);
  answers("fd00::1", "::ffff:10.0.0.1", "104.16.0.1");
  expect(await usable()).toEqual(["104.16.0.1"]);
  for (const refused of [["2606:4700::1", "10.0.0.1"], ["::1"], ["fe80::1"], []]) {
    answers(...refused);
    await expect(usable()).rejects.toThrow("Private address");
  }
});

it("packs saved site files and still opens snapshots saved as JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-format-"));
  const secret = randomBytes(32);
  const id = digest("account") + "." + digest("site");
  const data = randomBytes(300_000);
  const saved = { cookies: [], origins: [], browserMajor: 146 };
  const file = { path: "IndexedDB/https_site_0.indexeddb.leveldb/000003.log", data };
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", secret, iv).setAAD(Buffer.from(id));
    const old = { ...saved, nativeFiles: [{ ...file, data: data.toString("base64") }] };
    const body = Buffer.concat([cipher.update(JSON.stringify(old)), cipher.final()]);
    await writeFile(join(dir, id), Buffer.concat([iv, cipher.getAuthTag(), body]));

    const store = snapshots(dir, secret.toString("hex"));
    const state = await store.load(id);
    expect(state).toEqual({ ...saved, nativeFiles: [file] });
    if (!state) throw new Error("Missing snapshot");
    await store.save(id, state);
    expect((await readFile(join(dir, id))).length).toBeLessThan(data.length * 1.05);
    expect(await store.load(id)).toEqual(state);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("reports the size of site storage it cannot save, without naming the site", async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-limit-"));
  const database = join(dir, "IndexedDB", "https_private.example_0.indexeddb.leveldb");
  try {
    await mkdir(database, { recursive: true });
    await writeFile(join(database, "000003.log"), "");
    await truncate(join(database, "000003.log"), 257 * 1024 * 1024);
    await expect(captureFiles(dir)).rejects.toThrow(
      /^Browser storage limit exceeded: 257 MiB of 256 MiB in 1 of 4096 files$/u,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.effect("erases every policy of one account and fences late saves across store restarts", () =>
  Effect.promise(async () => {
    const dir = await mkdtemp(join(tmpdir(), "browser-erase-"));
    const key = randomBytes(32).toString("hex");
    const account = digest("acc_first");
    const first = account + "." + digest("site");
    const second = account + "." + digest("new-policy");
    const sibling = digest("acc_second") + "." + digest("other");
    const state = { cookies: [], origins: [], nativeFiles: [] };
    const store = snapshots(dir, key);
    try {
      await store.save(first, state);
      await store.save(second, state);
      await store.save(sibling, state);
      const late = store.save(first, state);
      const cleanup = snapshots(dir, key).erase(account);
      await Promise.all([late.catch(() => undefined), cleanup]);
      await expect(store.save(second, state)).rejects.toThrow("Deleted");
      const fresh = snapshots(dir, key);
      await expect(fresh.load(first)).rejects.toThrow("Deleted");
      expect(await fresh.load(sibling)).toEqual(state);
      expect((await readdir(dir)).filter((file) => !file.startsWith("."))).toEqual([sibling]);
      await fresh.erase();
      await expect(store.save(sibling, state)).rejects.toThrow("Deleted");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }),
);

const memoryBucket = () => {
  const objects = new Map<
    string,
    { bytes: ArrayBuffer; etag: string; customMetadata: Record<string, string> }
  >();
  let writes = 0;
  const bucket: SnapshotBucket = {
    head: async (key) => objects.get(key) ?? null,
    get: async (key) => {
      const found = objects.get(key);
      const body = found && new Response(found.bytes).body;
      return found && body ? { ...found, body } : null;
    },
    put: async (key, body, options) => {
      const bytes = await new Response(body).arrayBuffer();
      const current = objects.get(key)?.etag;
      const only = options?.onlyIf;
      if (only && ("etagMatches" in only ? only.etagMatches !== current : current)) return null;
      const etag = "v" + ++writes;
      const { customMetadata = {} } = options ?? {};
      objects.set(key, { bytes, etag, customMetadata });
      return { etag };
    },
    delete: async (keys) => {
      for (const key of [keys].flat()) objects.delete(key);
    },
    list: async ({ prefix, limit }) => ({
      objects: [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .slice(0, limit)
        .map((key) => ({ key })),
    }),
  };
  return { objects, bucket };
};

const hostedStore = (bucket: SnapshotBucket, request: Request) => {
  const target = snapshotTarget(new URL(request.url).pathname.split("/").pop() ?? "");
  return target
    ? snapshotRequest(bucket, request, "org", target)
    : Promise.resolve(new Response(null, { status: 403 }));
};

it("saves a large hosted profile in parts and never exposes a half-finished upload", async () => {
  const dir = await mkdtemp(join(tmpdir(), "browser-parts-"));
  const master = randomBytes(32).toString("hex");
  const account = digest("acc_first");
  const id = account + "." + digest("site");
  const { objects, bucket } = memoryBucket();
  let offline = (_name: string) => false;
  const container = (name: string) =>
    snapshots(join(dir, name), master, {
      url: "https://storage.invalid/state/org",
      secret: "secret",
      send: async (request) => {
        if (request.method === "PUT" && offline(request.url)) throw new Error("Offline");
        return hostedStore(bucket, request);
      },
    });
  const profile = (data: Buffer) => ({
    cookies: [],
    origins: [],
    nativeFiles: [{ path: "IndexedDB/chats", data }],
  });
  const parts = () => [...objects.keys()].filter((key) => key.includes(".part."));
  const same = (left: Buffer | undefined, right: Buffer) => left?.equals(right) === true;
  const file = async (name: string) => (await container(name).load(id))?.nativeFiles[0]?.data;
  const first = randomBytes(70 * 1024 * 1024);
  const second = randomBytes(first.length);
  try {
    const active = container("active");
    await active.save(id, profile(first));
    expect(parts()).toHaveLength(2);
    expect(same(await file("reader"), first)).toBe(true);
    const stale = container("stale");
    await stale.load(id);

    await active.load(id);
    offline = (url) => url.endsWith(".2");
    await expect(active.save(id, profile(second))).rejects.toThrow("Offline");
    offline = () => false;
    expect(same(await file("during"), first)).toBe(true);
    expect(same(await file("active"), second)).toBe(true);
    expect(parts()).toHaveLength(2);

    await expect(stale.save(id, profile(first))).rejects.toThrow("changed");
    expect(same(await file("after-conflict"), second)).toBe(true);

    const kept = parts().find((key) => objects.get(key)?.bytes.byteLength !== 64 * 1024 * 1024)!;
    const tail = objects.get(kept)!;
    for (const key of parts().filter((key) => key.endsWith(".2"))) objects.delete(key);
    await expect(file("missing-part")).rejects.toThrow();
    objects.set(kept, tail);

    const last = container("last");
    await last.load(id);
    await last.save(id, profile(Buffer.from("small")));
    expect([...objects.keys()]).toEqual(["org/" + id]);
    await last.load(id);
    await last.save(id, profile(first));
    await eraseSnapshots(bucket, "org", account);
    expect([...objects.keys()].filter((key) => key.startsWith("org/"))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.effect("restores the browser cache from hosted storage after the container disk is wiped", () =>
  Effect.promise(async () => {
    const dir = await mkdtemp(join(tmpdir(), "browser-cache-"));
    const master = randomBytes(32).toString("hex");
    const account = digest("acc_first");
    const id = account + "." + digest("site");
    const { objects, bucket } = memoryBucket();
    let available = true;
    const container = (name: string) =>
      snapshots(join(dir, name), master, {
        url: "https://storage.invalid/state/org",
        secret: "secret",
        send: async (request) => {
          const cache = request.url.endsWith(".cache");
          if (cache && !available) throw new Error("Offline");
          return hostedStore(bucket, request);
        },
      });
    const files = [
      { path: "Cache/Cache_Data/index", data: Buffer.from([0, 255, 128]) },
      { path: "Code Cache/js/empty", data: Buffer.alloc(0) },
      { path: "Code Cache/js/script", data: Buffer.from("compiled".repeat(1000)) },
    ];
    const state = { cookies: [], origins: [], nativeFiles: [] };
    try {
      const first = container("first");
      expect(await first.loadCache(id)).toEqual([]);
      await first.save(id, state);
      await first.saveCache(id, files.slice(0, 1));
      await first.saveCache(id, files);
      await first.settled();
      expect([...objects.keys()].sort()).toEqual(["org/" + id, "org/" + id + ".cache"]);
      const stored = Buffer.from(objects.get("org/" + id + ".cache")?.bytes ?? new ArrayBuffer(0));
      expect(stored.includes("compiled")).toBe(false);
      expect(stored.length).toBeLessThan(1000);

      const second = container("second");
      expect(await second.load(id)).toEqual(state);
      expect(await second.loadCache(id)).toEqual(files);
      available = false;
      expect(await container("offline").loadCache(id)).toEqual([]);
      await second.saveCache(id, files);
      await second.save(id, state);
      await second.settled();
      expect(await second.loadCache(id)).toEqual(files);
      available = true;

      const swapped = account + "." + digest("other");
      objects.set("org/" + swapped + ".cache", objects.get("org/" + id + ".cache")!);
      expect(await container("swapped").loadCache(swapped)).toEqual([]);

      await eraseSnapshots(bucket, "org", account);
      await second.saveCache(id, files);
      await second.settled();
      expect([...objects.keys()].filter((key) => key.startsWith("org/"))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }),
);

it.effect("fences a hosted upload that finishes after the deletion sweep", () =>
  Effect.promise(async () => {
    const account = digest("acc_first");
    const policyId = digest("policyId");
    const sibling = "org/" + digest("sibling") + "." + digest("site");
    const other = "org_two/" + account + "." + policyId;
    const objects = new Set(["org/" + account + "." + digest("other-site"), sibling, other]);
    const bucket: SnapshotBucket = {
      head: async (key) => (objects.has(key) ? {} : null),
      get: async () => null,
      put: async (key, body) => {
        if (typeof body !== "string") await eraseSnapshots(bucket, "org", account);
        objects.add(key);
        return { etag: "v1" };
      },
      delete: async (keys) => {
        for (const key of [keys].flat()) objects.delete(key);
      },
      list: async ({ prefix, limit }) => ({
        objects: [...objects]
          .filter((key) => key.startsWith(prefix))
          .slice(0, limit)
          .map((key) => ({ key })),
      }),
    };
    const upload = () =>
      snapshotRequest(
        bucket,
        new Request("https://storage.invalid/", {
          method: "PUT",
          body: new Uint8Array(28),
          headers: { "content-length": "28", "x-snapshot-version": "absent" },
        }),
        "org",
        { scope: account, policy: policyId, cache: false, part: undefined },
      );
    expect((await upload()).status).toBe(410);
    expect((await upload()).status).toBe(410);
    expect([...objects].filter((key) => key.startsWith("org/"))).toEqual([sibling]);
    await eraseSnapshots(bucket, "org");
    expect(objects.has(sibling)).toBe(false);
    expect(objects.has(other)).toBe(true);
    expect(
      (
        await snapshotRequest(bucket, new Request("https://storage.invalid/"), "org", {
          scope: digest("fresh"),
          policy: undefined,
          cache: false,
          part: undefined,
        })
      ).status,
    ).toBe(410);
  }),
);

vi.mock("node:dns/promises", async (load) => {
  const dns = await load<typeof import("node:dns/promises")>();
  return { ...dns, lookup: vi.fn(dns.lookup) };
});
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
vi.mock("cloudflare:sockets", () => ({ connect: () => undefined }));

it.effect("waits for a new container once and again only after it restarts", () =>
  Effect.promise(async () => {
    const { OrganizationBrowser } = await import("../../apps/hosted/cloud/browser/worker.ts");
    const stored = new Map<string, unknown>();
    const seen: string[] = [];
    let booting = 0;
    const container = {
      running: false,
      images: { browse: "image" },
      start() {
        container.running = true;
        booting = 2;
        seen.push("start");
      },
      interceptOutboundHttps: async () => undefined,
      setInactivityTimeout: async () => undefined,
      destroy: async () => undefined,
      getTcpPort: () => ({
        fetch: async (input: Request | string) => {
          const path = new URL(typeof input === "string" ? input : input.url).pathname;
          seen.push(path);
          if (path !== "/ready") return new Response("done");
          if (booting-- > 0) throw new Error("Not listening");
          return new Response(null, { status: 204 });
        },
      }),
    };
    const target = { fetch: async () => new Response() };
    const browser = new OrganizationBrowser(
      {
        container,
        exports: { BrowserEgress: () => target },
        storage: {
          get: async (key) => stored.get(key),
          put: async (key, value) => void stored.set(key, value),
        },
        blockConcurrencyWhile: (run) => run(),
      },
      {
        EXECUTOR_BROWSER_SECRET: "s".repeat(32),
        BROWSER_SNAPSHOT_KEY: "a".repeat(64),
        BROWSER_ORIGIN: "https://browser.example.com",
        BROWSERS: { getByName: () => target },
        SNAPSHOTS: memoryBucket().bucket,
      },
    );
    const call = async () => {
      seen.length = 0;
      const response = await browser.fetch(
        new Request("https://browser.example.com/mcp", {
          method: "POST",
          body: "{}",
          headers: {
            "x-executor-organization": "org",
            "x-executor-app-id": "app_test",
            "x-executor-browser-site": "https://example.org/",
          },
        }),
      );
      expect(await response.text()).toBe("done");
      return [...seen];
    };
    const cold = ["start", "/ready", "/ready", "/ready", "/mcp"];
    expect(await call()).toEqual(cold);
    expect(await call()).toEqual(["/mcp"]);
    container.running = false;
    expect(await call()).toEqual(cold);
  }),
);

it.effect("reassembles split viewer packets and bounds allocations", () =>
  Effect.sync(() => {
    const seen: number[][] = [];
    const read = packets((kind, data) => seen.push([kind, ...data]));
    read(Uint8Array.of(1, 0, 0));
    read(Uint8Array.of(0, 2, 7));
    read(Uint8Array.of(8, 2, 0, 0, 0, 1, 9));
    expect(seen).toEqual([
      [1, 7, 8],
      [2, 9],
    ]);
    read(Uint8Array.of(7, 0, 0, 0, 1, 4, 7, 0, 0, 0, 1, 5, 6, 0, 0, 0, 1, 6));
    expect(seen.at(-1)).toEqual([6, 4, 5, 6]);
    expect(() => read(Uint8Array.of(1, 0, 64, 0, 1))).toThrow("Invalid viewer packet");
  }),
);

it.effect("reduces video bitrate under pressure and recovers within the viewport budget", () =>
  Effect.sync(() => {
    const changes: number[] = [];
    const rate = adaptiveRate(videoBudget(2560, 1440), (next) => changes.push(next));
    rate.sample(50, false, true);
    rate.sample(260, false, true);
    expect(changes).toEqual([12_902_400]);
    rate.sample(50, true, true);
    expect(changes.at(-1)).toBe(9_031_680);
    rate.sample(51, false, false);
    expect(changes).toHaveLength(2);
    rate.resize(videoBudget(1280, 720));
    expect(changes.at(-1)).toBe(3_920_000);
    for (let i = 0; i < 20; i++) rate.sample(50, false, true);
    expect(changes.at(-1)).toBe(8_000_000);
    for (let i = 0; i < 20; i++) rate.sample(500, true, true);
    expect(changes.at(-1)).toBe(1_500_000);
  }),
);

interface FakeLayer {
  readonly layerId: string;
  readonly unsupported?: string;
  readonly picture?: { readonly data: string; readonly parts: readonly object[] };
}
const base64 = (text: string) => Buffer.from(text).toString("base64");

const watchStream = (layers: () => readonly FakeLayer[], rtc = false) => {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const calls: string[] = [];
  let changed!: () => void;
  const session = {
    on: (_: string, listener: () => void) => {
      changed = listener;
    },
    detach: async () => undefined,
    send: async (method: string) => {
      calls.push(method);
      if (method === "Page.getLayoutMetrics")
        return { visualViewport: { clientWidth: 200 }, cssVisualViewport: { clientWidth: 100 } };
      if (method === "LayerTree.getExecutorResource") return { data: base64("font") };
      if (method !== "LayerTree.captureExecutorLayers") return {};
      const box = { width: 200, height: 160, opacity: 1, clips: [] };
      return { layers: layers().map((layer) => ({ ...box, ...layer })) };
    },
  };
  const page = {
    context: () => ({ newCDPSession: async () => session }),
    on: () => undefined,
    off: () => undefined,
    mainFrame: () => undefined,
  } as unknown as Page;
  const received: (readonly [kind: number, value: Record<string, unknown>, data: string])[] = [];
  const waiting = new Set<() => void>();
  const text = new TextDecoder();
  const read = packets((kind, data) => {
    const end = kind < 4 ? 0 : 4 + new DataView(data.buffer).getUint32(0);
    const value = JSON.parse(text.decode(kind < 4 ? data : data.subarray(4, end)));
    const rest = Buffer.from(data.subarray(end));
    received.push([kind, value, String(value.packed ? inflateRawSync(rest) : rest)]);
    for (const check of waiting) check();
  });
  const until = <T>(find: () => T | undefined) =>
    new Promise<T>((resolve) => {
      const check = () => {
        const found = find();
        if (found === undefined) return;
        waiting.delete(check);
        resolve(found);
      };
      waiting.add(check);
      check();
    });
  const send = response.write.bind(response);
  vi.spyOn(response, "write").mockImplementation((chunk: Uint8Array) => {
    read(chunk);
    return send(chunk);
  });
  const stream = liveStream(response, {
    page,
    controller: {
      ready: Promise.resolve(),
      display: undefined,
      scale: 1,
      width: 100,
      height: 80,
      relay: () => undefined,
      density: async () => ({ width: 100, height: 80 }),
      still: async () => undefined,
      blockedOrigin: () => "",
      followOrigin: () => () => undefined,
      input: async () => undefined,
      close: async () => undefined,
    },
    extension: undefined,
    codecs: [],
    valid: () => true,
    input: async () => undefined,
    rtc,
    popup: false,
  });
  return {
    response,
    stream,
    calls,
    change: () => changed(),
    message: (field: string) => until(() => received.find(([, value]) => field in value)?.[1]),
    frames: async (count: number) => {
      const frames = () => received.filter(([kind]) => kind === 6);
      await until(() => (frames().length >= count ? true : undefined));
      return frames().map(([, , data]) => JSON.parse(data));
    },
    sent: (kind: number) =>
      received.filter(([each]) => each === kind).map(([, value, data]) => ({ ...value, data })),
  };
};

it.effect("draws a page from commands and sends only what changed", () =>
  Effect.promise(async () => {
    const parts = [{ offset: 6, resourceId: "7" }];
    let words = "hello world";
    let known = false;
    const viewer = watchStream(() => {
      const picture = { picture: { data: base64(words), parts } };
      return [
        { layerId: "1", ...(!known || words !== "hello world" ? picture : {}) },
        { layerId: "2", unsupported: "content" },
      ];
    });
    try {
      const [frame] = await viewer.frames(1);
      expect(frame).toMatchObject({ width: 100, height: 80, units: 2 });
      expect(frame.layers.map(({ id }: { id: string }) => id)).toEqual(["1:1"]);
      expect(frame.regions).toEqual([{ x: 0, y: 0, width: 100, height: 80 }]);
      expect(viewer.sent(4)).toEqual([{ id: "1:7", packed: false, data: "font" }]);
      known = true;
      words = "hello there world";
      viewer.change();
      await viewer.frames(2);
      expect(viewer.sent(5)[0]).toMatchObject({ start: 0, end: 0, data: "hello world" });
      expect(viewer.sent(5)[1]).toMatchObject({ start: 6, end: 5, data: "there " });
      expect(viewer.sent(4)).toHaveLength(1);
    } finally {
      viewer.stream.close();
    }
  }),
);

it.effect("asks for pixels of the whole page from a browser without draw commands", () =>
  Effect.promise(async () => {
    const viewer = watchStream(() => {
      throw new Error("'LayerTree.captureExecutorLayers' wasn't found");
    });
    try {
      expect(await viewer.frames(1)).toEqual([
        {
          width: 100,
          height: 80,
          units: 1,
          layers: [],
          regions: [{ x: 0, y: 0, width: 100, height: 80 }],
        },
      ]);
    } finally {
      viewer.stream.close();
    }
  }),
);

it.effect("stops drawing while the viewer is behind and catches up on its answer", () =>
  Effect.promise(async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(200);
    let version = 0;
    const viewer = watchStream(() => [
      { layerId: "1", picture: { data: base64("version " + ++version), parts: [] } },
    ]);
    const captures = () =>
      viewer.calls.filter((method) => method === "LayerTree.captureExecutorLayers").length;
    try {
      const { probe, streamId } = await viewer.message("probe");
      await viewer.frames(1);
      const before = captures();
      clock.mockReturnValue(900);
      viewer.change();
      viewer.change();
      await viewer.stream.signal({ streamId, probe: 99 });
      expect(captures()).toBe(before);
      await viewer.stream.signal({ streamId, probe });
      await viewer.frames(2);
      expect(captures()).toBe(before + 1);
    } finally {
      viewer.stream.close();
      clock.mockRestore();
    }
  }),
);

it.effect("offers WebRTC to a viewer whose stream is already full", () =>
  Effect.promise(async () => {
    const data = randomBytes(1024 * 1024).toString("base64");
    const viewer = watchStream(() => [{ layerId: "1", picture: { data, parts: [] } }], true);
    try {
      await viewer.frames(1);
      expect(viewer.response.writableNeedDrain).toBe(true);
      expect((await viewer.message("offer")).offer).toContain("a=candidate:");
    } finally {
      viewer.stream.close();
    }
  }),
);

it.effect("finds the parts of a page that need pixels", () =>
  Effect.sync(() => {
    const page = { x: 0, y: 0, width: 400, height: 300 };
    const moved = (x: number, y: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1];
    const box = { width: 100, height: 50, clips: [] };
    const clip = { rect: { x: 0, y: 0, width: 60, height: 1000 }, transform: moved(20, 0) };
    expect(
      pixelRegions(
        [
          box,
          { ...box, unsupported: "content", transform: moved(10.5, 20) },
          { ...box, unsupported: "effect", transform: moved(350, 280) },
          { ...box, unsupported: "content", transform: moved(500, 0) },
          { ...box, unsupported: "content", transform: moved(20, 25), width: 50, height: 20 },
        ],
        page,
      ),
    ).toEqual([
      { x: 10, y: 20, width: 101, height: 50 },
      { x: 350, y: 280, width: 50, height: 20 },
    ]);
    expect(pixelRegions([{ ...box, unsupported: "motion", clips: [clip] }], page, 2)).toEqual([
      { x: 10, y: 0, width: 30, height: 300 },
    ]);
  }),
);

it.effect("keeps the video's size while a page scrolls", () =>
  Effect.sync(() => {
    const page = { x: 0, y: 0, width: 1000, height: 700 };
    const first = cropAround([{ x: 10, y: 70, width: 500, height: 300 }], page);
    expect(first).toEqual({ x: 0, y: 64, width: 512, height: 320 });
    expect(cropAround([{ x: 10, y: 64, width: 500, height: 280 }], page, first)).toBe(first);
    expect(cropAround([{ x: 10, y: 60, width: 500, height: 300 }], page, first)).not.toBe(first);
    expect(cropAround([{ x: 10, y: 70, width: 50, height: 30 }], page, first)).toEqual({
      x: 0,
      y: 64,
      width: 64,
      height: 64,
    });
    expect(cropAround([], page, first)).toBeUndefined();
  }),
);

it.effect("cuts a rectangle out of a screenshot without losing a pixel", () =>
  Effect.promise(async () => {
    const [width, height, step] = [5, 6, 3];
    const pixel = (x: number, y: number) => [x * 40, y * 30, (x * y * 17) % 256];
    const rows = Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) => pixel(x, y)).flat(),
    );
    const filtered = rows.map((row, y) => {
      const filter = y % 5;
      const above = rows[y - 1] ?? row.map(() => 0);
      return [
        filter,
        ...row.map((value, i) => {
          const left = row[i - step] ?? 0;
          const up = above[i]!;
          const corner = i < step ? 0 : above[i - step]!;
          const near = [left, up, corner].toSorted(
            (a, b) => Math.abs(left + up - corner - a) - Math.abs(left + up - corner - b),
          )[0]!;
          return (value - [0, left, up, (left + up) >> 1, near][filter]!) & 255;
        }),
      ];
    });
    const chunk = (type: string, data: Buffer) => {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(data.length);
      return Buffer.concat([size, Buffer.from(type), data, Buffer.alloc(4)]);
    };
    const header = Buffer.from([0, 0, 0, width, 0, 0, 0, height, 8, 2, 0, 0, 0]);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(Buffer.from(filtered.flat()))),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    const cut = await cropPng(png, { x: 1, y: 2, width: 3, height: 4 });
    expect([cut.readUInt32BE(16), cut.readUInt32BE(20)]).toEqual([3, 4]);
    const length = cut.readUInt32BE(33);
    expect([...inflateSync(cut.subarray(41, 41 + length))]).toEqual(
      [2, 3, 4, 5].flatMap((y) => [0, ...[1, 2, 3].flatMap((x) => pixel(x, y))]),
    );
  }),
);

it.effect("keeps a 4K viewport and bounds larger displays without stretching", () =>
  Effect.sync(() => {
    expect(viewport(3840, 2160)).toEqual({ width: 3840, height: 2160 });
    expect(viewport(5120, 2880)).toEqual({ width: 3840, height: 2160 });
    expect(viewport(2560, 1440)).toEqual({ width: 2560, height: 1440 });
    const tall = viewport(3840, 2880);
    expect(tall.width / tall.height).toBeCloseTo(4 / 3, 2);
    expect(tall.width * tall.height).toBeLessThanOrEqual(3840 * 2160);
  }),
);
