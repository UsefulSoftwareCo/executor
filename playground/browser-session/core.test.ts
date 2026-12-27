import { packets, viewType } from "../../packages/ui/src/implementation/dashboard/browser-view.ts";
import { viewport } from "../../packages/browser/src/interactive.ts";
import { publicAddresses } from "../../packages/browser/src/proxy.ts";
import { adaptiveRate, videoBudget } from "../../packages/browser/src/pixels.ts";
import { liveProfiles, type ViewerTab } from "../../packages/browser/src/live-profiles.ts";
import { liveStream } from "../../packages/browser/src/stream.ts";
import { viewerInputs } from "../../packages/ui/src/implementation/dashboard/browser-stream.ts";
import {
  browserExplorationRouter,
  managedBrowserSession,
} from "../../packages/apps/src/browser.ts";

import { createHmac, randomBytes } from "node:crypto";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { lookup } from "node:dns/promises";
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
import { anyPublicSite, declaredGrant, type Grant } from "../../packages/browser/src/policy.ts";
import { tabRules } from "../../packages/browser/src/tab-limits.ts";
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

it("keeps wheel bursts ahead of clicks and keys", async () => {
  const scroll = { type: "scroll", x: 90, y: 70, deltaX: 0, deltaY: 8 } as const;
  const click = { type: "click", x: 90, y: 70 } as const;
  const key = { type: "key", key: "Enter" } as const;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const delivered: unknown[] = [];
  const send = viewerInputs(async (events) => {
    delivered.push(...events);
    await gate;
    if (events.includes(key)) finish();
  });
  for (let i = 0; i < 160; i++) send(scroll);
  send({ ...scroll, x: 130 });
  send(click);
  send({ ...scroll, deltaY: -24 });
  send(key);
  expect(delivered).toEqual([scroll]);
  release();
  await done;
  expect(delivered).toEqual([
    scroll,
    { ...scroll, deltaY: 159 * 8 },
    { ...scroll, x: 130 },
    click,
    { ...scroll, deltaY: -24 },
    key,
  ]);
});

it("sends the whole mouse path without one request per movement", async () => {
  const move = (x: number) => ({ type: "move", x, y: 5.25 }) as const;
  const moves = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, index) => move(from + index));
  const press = { type: "press", x: 9, y: 5, clicks: 1 } as const;
  const posted: unknown[] = [];
  const send = viewerInputs(async (events) => void posted.push(events));
  for (const event of moves(0, 60)) send(event);
  expect(posted).toEqual([]);
  send(press);
  expect(posted).toEqual([[...moves(29, 60), press]]);

  const hovered: unknown[] = [];
  const hover = viewerInputs(
    async (events) => void hovered.push(events),
    () => true,
  );
  hover(move(1));
  expect(hovered).toEqual([[move(1)]]);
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

vi.mock("node:dns/promises", async (load) => {
  const dns = await load<typeof import("node:dns/promises")>();
  return { ...dns, lookup: vi.fn(dns.lookup) };
});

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
    read(Uint8Array.of(4, 0, 0, 0, 1, 4, 4, 0, 0, 0, 1, 5, 3, 0, 0, 0, 1, 6));
    expect(seen.at(-1)).toEqual([3, 4, 5, 6]);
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

const watchStream = (pictures: () => Buffer) => {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const received: (readonly [kind: number, data: Buffer])[] = [];
  const waiting = new Set<() => void>();
  const read = packets((kind, data) => {
    received.push([kind, Buffer.from(data)]);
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
  const messages = (field: string) =>
    received
      .filter(([kind]) => kind === 0)
      .map(([, data]): Record<string, unknown> => JSON.parse(data.toString()))
      .filter((value) => field in value);
  const stills = () => received.filter(([kind]) => kind === 3).map(([, data]) => data);
  const stream = liveStream(response, {
    page: {} as Page,
    controller: {
      ready: Promise.resolve(),
      display: undefined,
      scale: 1,
      width: 100,
      height: 80,
      relay: () => undefined,
      density: async () => true,
      still: async () => {
        const size = Buffer.alloc(24);
        size.writeUInt32BE(100, 16);
        size.writeUInt32BE(80, 20);
        return Buffer.concat([size, pictures()]);
      },
      blockedOrigin: () => "",
      followOrigin: () => () => undefined,
      input: async () => undefined,
      release: async () => undefined,
      close: async () => undefined,
    },
    extension: undefined,
    codecs: [],
    valid: () => true,
    popup: false,
  });
  return {
    response,
    stream,
    message: (field: string, count = 1) => until(() => messages(field)[count - 1]),
    still: (count: number) =>
      until(() => stills()[count - 1]).then((data) => data.subarray(24).toString()),
    stills: () => stills().length,
  };
};

it("limits each tab to its own hosts and leaves a person's tab alone", () => {
  const narrow = ["https://app.example.com"];
  const wide = ["https://app.example.com", "https://*.cdn.example.net"];
  const rules = tabRules([
    { id: "person", access: anyPublicSite },
    { id: "old", access: narrow },
    { id: "new", access: wide },
  ]);
  const reaches = (tab: string | -1, url: string) => {
    const applies = rules.filter(
      ({ tabs, exceptTabs, regexFilter }) =>
        (tabs ? tabs.includes(tab) : !exceptTabs?.includes(tab)) &&
        (!regexFilter || new RegExp(regexFilter, "u").test(url)),
    );
    return !applies.length || applies.some(({ allow }) => allow);
  };
  expect(reaches("person", "https://elsewhere.example/")).toBe(true);
  for (const tab of ["old", "new", -1] as const) {
    expect(reaches(tab, "wss://app.example.com/live")).toBe(true);
    for (const url of [
      "https://app.example.com.evil.example/",
      "https://appxexample.com/",
      "https://a.b.cdn.example.net/",
      "https://cdn.example.net/",
      "http://app.example.com/",
    ])
      expect(reaches(tab, url)).toBe(false);
  }
  expect(reaches("old", "https://a.cdn.example.net/")).toBe(false);
  expect(reaches("new", "https://a.cdn.example.net/")).toBe(true);
  expect(reaches("just-opened", "https://app.example.com/")).toBe(false);
  expect(tabRules([{ id: "person", access: anyPublicSite }])).toEqual([]);
});

it("saves the session of a page that never lets go", async () => {
  const release = vi.fn(async () => "saved" as const);
  const open = async () => ({ isClosed: () => false });
  const profiles = liveProfiles(
    { open, release } as unknown as Parameters<typeof liveProfiles>[0],
    {} as Parameters<typeof liveProfiles>[1],
    { maxContexts: 1 } as Parameters<typeof liveProfiles>[2],
  );
  const grant = { origins: ["https://example.com"] } as unknown as Grant;
  const controller = { close: () => new Promise<void>(() => undefined) };
  const tab = { kind: "viewer", controller } as unknown as ViewerTab;
  (await profiles.acquire("profile", grant, "viewer")).tabs.add(tab);
  expect(await profiles.leave("profile", tab, true)).toBe("saved");
  expect(release.mock.calls).toEqual([["profile", true]]);
});

it("sends no pictures while the viewer is behind and catches up on its answer", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(200);
  let version = 0;
  const viewer = watchStream(() => Buffer.from("version " + ++version));
  try {
    const { probe, streamId } = await viewer.message("probe");
    expect(await viewer.still(1)).toBe("version 1");
    clock.mockReturnValue(2500);
    await viewer.message("probe", 4);
    await viewer.stream.signal({ streamId, probe: 99 });
    expect(viewer.stills()).toBe(1);
    await viewer.stream.signal({ streamId, probe });
    expect(await viewer.still(2)).toBe("version 2");
  } finally {
    viewer.stream.close();
    clock.mockRestore();
  }
});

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
