import { Effect, Exit, Schema, Scope } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAppsHost } from "../src/node/host-process.ts";
import { type CopySubrequestLimits, defaultHostLimits } from "../src/contracts/limits.ts";
import type { CapabilitiesHandler } from "../src/node/host-client.ts";
import type { Invocation } from "../src/worker/records.ts";
import { PlatformStopped, type PlatformStopReport } from "../src/contracts/host-api.ts";
import { buildApp } from "../../apps-next/testing/build.ts";

export type { CopySubrequestLimits, Invocation };

const fixture = path.resolve(import.meta.dirname, "../../apps-next/testing/subrequest-spender");

export interface Hit {
  readonly path: string;
  readonly copy: string;
  readonly n: number;
  readonly request: string;
  readonly event: string;
  readonly phase: string;
  readonly at: number;
}

export interface CopyHost {
  readonly call: (
    method: string,
    route: string,
  ) => Promise<{ readonly status: number; readonly body: string }>;
  readonly records: () => Promise<ReadonlyArray<Invocation>>;
  readonly until: <A>(
    found: (records: ReadonlyArray<Invocation>) => A | undefined,
    withinMs: number,
  ) => Promise<A | undefined>;
  readonly ring: () => Promise<void>;
  readonly hits: () => ReadonlyArray<Hit>;
  readonly hitsUntil: <A>(
    found: (hits: ReadonlyArray<Hit>) => A | undefined,
    withinMs: number,
  ) => Promise<A | undefined>;
  readonly asked: () => ReadonlyArray<string>;
  readonly recorded: () => ReadonlyArray<{ readonly id: string; readonly at: number }>;
  readonly receiver: string;
  readonly output: () => string;
  readonly fetched: (
    method: string,
    route: string,
  ) => Promise<{
    readonly status?: number;
    readonly first?: string;
    readonly stop?: PlatformStopReport;
    readonly bodyStop?: PlatformStopReport;
  }>;
  readonly swallowUntilRefused: (most: number) => Promise<{
    readonly first: { readonly sent: boolean; readonly copy: string };
    readonly refused: { readonly sent: boolean; readonly copy: string } | undefined;
  }>;
  readonly swallow: () => Promise<{ readonly sent: boolean; readonly copy: string }>;
  readonly swallowAfterQuiet: (
    quietMs: number,
    attempts: number,
  ) => Promise<Invocation | undefined>;
  readonly restart: () => Promise<number>;
  readonly redeploy: () => Promise<{
    readonly ok: boolean;
    readonly from: number;
    readonly at: number;
  }>;
  readonly pause: (ms: number) => Promise<void>;
  readonly wakeAhead: (
    aheadMs: number,
    holdMs?: number,
  ) => {
    readonly at: number;
    readonly answer: Promise<{ readonly status: number }>;
  };
  readonly later: (aheadMs: number) => Promise<{ readonly at: number; readonly copy: string }>;
  readonly untilPast: (at: number) => Promise<void>;
}

export interface HookPlan {
  readonly checks: number;
  readonly fail?: boolean | undefined;
  readonly waitMs?: number | undefined;
}

const unlinkEvents = (attempts: ReadonlyArray<HookPlan>, to: () => string) => {
  let claim = 0;
  const asked: Array<string> = [];
  let attempt = 0;
  let pending = attempts.length > 0;
  const event = () => ({
    id: "evt_unlink_1",
    kind: "unlinking",
    cause: "unlink",
    account: {
      name: "service",
      owner: { kind: "user", userId: "u1" },
      accountId: "acc_1",
      label: JSON.stringify({
        to: to(),
        checks: attempts[attempt]?.checks ?? 0,
        fail: attempts[attempt]?.fail === true,
        waitMs: attempts[attempt]?.waitMs ?? 0,
      }),
      externalId: null,
    },
  });
  const recorded: Array<{ readonly id: string; readonly at: number }> = [];
  const handler: CapabilitiesHandler = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const pathname = new URL(request.url, "http://control.internal").pathname;
    if (pathname.endsWith("/app-events/record")) {
      const call = (yield* request.json) as {
        readonly events: ReadonlyArray<{ readonly id: string }>;
      };
      for (const each of call.events) recorded.push({ id: each.id, at: Date.now() });
      return HttpServerResponse.jsonUnsafe({ ok: true, value: { refused: [] } });
    }
    const route = /\/events\/(due|start|release|result)$/u.exec(pathname)?.[1];
    if (route === undefined) return undefined;
    const body = (yield* request.json) as {
      readonly id?: string;
      readonly claim?: string;
      readonly result?: { readonly ok: boolean; readonly error?: { readonly reason: string } };
    };
    switch (route) {
      case "due":
        return HttpServerResponse.jsonUnsafe({ events: pending ? [event()] : [], next: null });
      case "start":
        asked.push(`start ${body.id}`);
        if (pending) claim += 1;
        return HttpServerResponse.jsonUnsafe(
          pending
            ? { deliver: true, claim: `claim-${claim}`, remainingMs: 30_000 }
            : { deliver: false },
        );
      case "release":
        asked.push(`release ${body.id} ${body.claim}`);
        return HttpServerResponse.jsonUnsafe({
          released: pending && body.claim === `claim-${claim}`,
        });
      default: {
        const ok = body.result?.ok === true;
        const reason = body.result?.error?.reason ?? "failed";
        asked.push(`result ${body.id} ${ok ? "ok" : reason}`);
        attempt += 1;
        pending = !ok && reason === "SubrequestBudget" && attempt < attempts.length;
        return HttpServerResponse.jsonUnsafe({ next: pending ? Date.now() : null });
      }
    }
  });
  return { handler, asked, recorded };
};

const receiving = Effect.acquireRelease(
  Effect.promise(async () => {
    const hits: Array<Hit> = [];
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://receiver.invalid");
      const query = (name: string) => url.searchParams.get(name) ?? "";
      hits.push({
        path: url.pathname,
        copy: query("copy"),
        n: Number(query("n")),
        request: query("request"),
        event: query("event"),
        phase: query("at"),
        at: Date.now(),
      });
      response.end("ok");
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    const { port } = server.address() as AddressInfo;
    return { server, hits, origin: `http://127.0.0.1:${port}` };
  }),
  ({ server }) =>
    Effect.promise(
      () =>
        new Promise<void>((closed) => {
          server.closeAllConnections();
          server.close(() => closed());
        }),
    ),
);

const waitFor = async <A>(read: () => A | undefined, withinMs: number, everyMs: number) => {
  const by = Date.now() + withinMs;
  for (;;) {
    const picked = read();
    if (picked !== undefined || Date.now() >= by) return picked;
    await new Promise((done) => setTimeout(done, everyMs));
  }
};

export interface CopyHostOptions {
  readonly copySubrequests: CopySubrequestLimits;
  readonly unlinkPlans?: ReadonlyArray<HookPlan> | undefined;
  readonly platformSubrequests?: number | undefined;
  readonly probeCopy?: "forged" | "unanswered" | undefined;
  readonly setWakePause?: { readonly beyondMs: number; readonly pauseMs: number } | undefined;
  readonly setWakeLate?: { readonly beyondMs: number; readonly lateMs: number } | undefined;
  readonly alarmPauseAfterSettleMs?: number | undefined;
  readonly idleMs?: number | undefined;
}

const served = (options: CopyHostOptions): Effect.Effect<CopyHost, never, Scope.Scope> =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(path.join(tmpdir(), "copy-host-"))),
      (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
    );
    const receiver = yield* receiving;
    const store = unlinkEvents(options.unlinkPlans ?? [], () => receiver.origin);
    const lines: Array<string> = [];
    const out = path.join(directory, "app.js");
    yield* Effect.promise(() => buildApp(fixture, out));
    const host = yield* startAppsHost({
      directory: path.join(directory, "host"),
      hostLimits:
        options.idleMs === undefined
          ? defaultHostLimits
          : { ...defaultHostLimits, idleGapMs: options.idleMs, idleHoldMs: options.idleMs },
      copySubrequests: options.copySubrequests,
      readsLeaveCopyForTest: true,
      platformSubrequestsForTest: options.platformSubrequests,
      probeCopyForTest: options.probeCopy,
      setWakePauseForTest: options.setWakePause,
      setWakeLateForTest: options.setWakeLate,
      alarmPauseAfterSettleForTestMs: options.alarmPauseAfterSettleMs,
      capabilities: store.handler,
      egress: { allowPrivateAppFetch: true },
      onOutput: (line) => lines.push(line),
    }).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
    const app = `app_spender_${crypto.randomUUID().slice(0, 8)}`;
    const build = `bld_${crypto.randomUUID().slice(0, 8)}`;
    yield* host
      .storeBuild(build, {
        mainModule: "app.js",
        modules: { "app.js": readFileSync(out, "utf8") },
        url: `https://${app}.test.invalid`,
        vendor: null,
      })
      .pipe(Effect.orDie);
    const deployed = yield* host.deploy(app, build, "organization:local").pipe(Effect.orDie);
    if (!deployed.ok) return yield* Effect.die(new Error(JSON.stringify(deployed.error)));
    yield* host.deployed(app, build).pipe(Effect.orDie);
    const caller = { user: { id: "u1", name: "User u1" }, organization: { id: "local" } };
    const call = async (method: string, route: string) => {
      const response = await Effect.runPromise(
        host.call(app, new Request(`https://${app}.test.invalid${route}`, { method }), caller, {
          via: "request",
        }),
      );
      return { status: response.status, body: await response.text() };
    };
    const swallowed = async () => {
      const answer = await call("POST", `/swallow?to=${encodeURIComponent(receiver.origin)}`);
      if (answer.status !== 200)
        throw new Error(`/swallow answered ${answer.status}: ${answer.body}`);
      return JSON.parse(answer.body) as { readonly sent: boolean; readonly copy: string };
    };
    const records = async () => {
      const answer = await Effect.runPromise(
        host.records(app, { op: "calls", filter: { limit: 500 } }).pipe(Effect.orDie),
      );
      if (!answer.ok) throw new Error(JSON.stringify(answer.error));
      return [...(answer.value as ReadonlyArray<Invocation>)].sort(
        (a, b) => a.startedAt - b.startedAt,
      );
    };
    const until = async <A>(
      found: (records: ReadonlyArray<Invocation>) => A | undefined,
      withinMs: number,
    ) => {
      const by = Date.now() + withinMs;
      for (;;) {
        const picked = found(await records());
        if (picked !== undefined || Date.now() >= by) return picked;
        await new Promise((done) => setTimeout(done, 200));
      }
    };
    return {
      call,
      records,
      until,
      ring: () => Effect.runPromise(host.events(app).pipe(Effect.orDie)),
      hits: () => [...receiver.hits],
      hitsUntil: <A>(found: (hits: ReadonlyArray<Hit>) => A | undefined, withinMs: number) =>
        waitFor(() => found(receiver.hits), withinMs, 50),
      asked: () => [...store.asked],
      recorded: () => [...store.recorded],
      receiver: receiver.origin,
      output: () => lines.join("\n"),
      fetched: async (method: string, route: string) => {
        const fetch = host.fetchFor(app, caller, { via: "request" });
        const stopOf = (error: unknown): PlatformStopReport => {
          if (error instanceof PlatformStopped) return error.stop;
          throw error;
        };
        const response = await fetch(`https://${app}.test.invalid${route}`, { method }).catch(
          stopOf,
        );
        if (!(response instanceof Response)) return { stop: response };
        if (response.body === null) return { status: response.status };
        const reader = response.body.getReader();
        const first = await reader.read();
        const rest = await (async () => {
          for (;;) if ((await reader.read()).done) return undefined;
        })().catch(stopOf);
        return {
          status: response.status,
          first: first.done ? "" : new TextDecoder().decode(first.value),
          ...(rest === undefined ? {} : { bodyStop: rest }),
        };
      },
      swallow: () => swallowed(),
      swallowAfterQuiet: async (quietMs: number, attempts: number) => {
        for (let attempt = 0; attempt < attempts; attempt++) {
          await new Promise((done) => setTimeout(done, quietMs + 500));
          await swallowed();
          const by = Date.now() + quietMs * 2;
          for (;;) {
            const refused = (await records()).find((row) => row.name === "outbound refused");
            if (refused !== undefined) return refused;
            if (Date.now() >= by) break;
            await new Promise((done) => setTimeout(done, 200));
          }
        }
        return undefined;
      },
      swallowUntilRefused: async (most: number) => {
        const first = await swallowed();
        for (let sent = 0; sent < most; sent++) {
          const next = await swallowed();
          if (!next.sent) return { first, refused: next };
        }
        return { first, refused: undefined };
      },
      pause: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
      wakeAhead: (aheadMs: number, holdMs = 0) => {
        const at = Date.now() + aheadMs;
        return { at, answer: call("POST", `/wake?at=${at}&holdMs=${holdMs}`) };
      },
      later: async (aheadMs: number) => {
        const at = Date.now() + aheadMs;
        const answer = await call(
          "POST",
          `/later?at=${at}&to=${encodeURIComponent(receiver.origin)}`,
        );
        if (answer.status !== 200)
          throw new Error(`/later answered ${answer.status}: ${answer.body}`);
        return { at, copy: copyOf(answer.body) };
      },
      untilPast: (at: number) =>
        new Promise<void>((done) => setTimeout(done, Math.max(0, at - Date.now()))),
      restart: async () => {
        const at = Date.now();
        await Effect.runPromise(host.restart(app).pipe(Effect.orDie));
        return at;
      },
      redeploy: async () => {
        const from = Date.now();
        const next = `bld_${crypto.randomUUID().slice(0, 8)}`;
        await Effect.runPromise(
          host
            .storeBuild(next, {
              mainModule: "app.js",
              modules: { "app.js": readFileSync(out, "utf8") },
              url: `https://${app}.test.invalid`,
              vendor: null,
            })
            .pipe(Effect.orDie),
        );
        const deployed = await Effect.runPromise(
          host.deploy(app, next, "organization:local").pipe(Effect.orDie),
        );
        await Effect.runPromise(host.deployed(app, next).pipe(Effect.orDie));
        return { ok: deployed.ok, from, at: Date.now() };
      },
    };
  });

export const copyHost = (options: CopyHostOptions): Effect.Effect<CopyHost, never, Scope.Scope> =>
  Effect.map(
    Effect.acquireRelease(
      Effect.promise(async () => {
        const scope = await Effect.runPromise(Scope.make());
        const host = await Effect.runPromise(
          served(options).pipe(Effect.provideService(Scope.Scope, scope)),
        ).catch(async (cause: unknown) => {
          await Effect.runPromise(Scope.close(scope, Exit.void));
          throw cause;
        });
        return { host, scope };
      }),
      ({ scope }) => Effect.promise(() => Effect.runPromise(Scope.close(scope, Exit.void))),
    ),
    ({ host }) => host,
  );

export const QUIET = 60;
export const HARD = 160;
export const PLATFORM = 40;
export const WAIT_MS = 60_000;

export const limits: CopySubrequestLimits = {
  letGoQuietAt: QUIET,
  letGoAt: HARD,
  probeEveryMs: 1_000,
};

export const letGos = (records: ReadonlyArray<Invocation>) =>
  records.filter((row) => row.name === "let go" && row.errorTag === "SubrequestBudget");

export const spentBy = (row: Invocation) =>
  Number(/its copy made (\d+) outbound requests/u.exec(row.errorMessage ?? "")?.[1]);

export const startsAfter = (records: ReadonlyArray<Invocation>, at: number) =>
  records.filter((row) => row.name === "starting" && row.startedAt >= at);

export const named = (records: ReadonlyArray<Invocation>, name: string) =>
  records.filter((row) => row.name === name);

export const copyOf = (body: string) =>
  Schema.decodeUnknownSync(Schema.Struct({ copy: Schema.String }))(JSON.parse(body)).copy;

export const hitsOf = (hits: ReadonlyArray<Hit>, path: string, copy?: string) =>
  hits.filter((hit) => hit.path === path && (copy === undefined || hit.copy === copy));
