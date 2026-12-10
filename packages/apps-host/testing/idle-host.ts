import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, type Scope } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultHostLimits } from "../src/contracts/limits.ts";
import { startAppsHost } from "../src/node/host-process.ts";
import type { Invocation } from "../src/worker/records.ts";

export type { Invocation };

const copyModule = `
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
const description = {
  contractVersion: 1, appsVersion: "2.0.0", effectVersion: "4.1.6", mcp: null, accounts: [],
  settings: [], scheduledJobs: [], unknownReason: null, startFailure: null, publicPaths: [],
  http: { firstResponseMs: null },
};
export default class extends WorkerEntrypoint {
  async describe() { return description; }
}
export class App extends DurableObject {
  #status() {
    const next = this.ctx.storage.kv.get("wake-at") ?? null;
    return {
      inFlight: false, openCalls: 0, reasons: next !== null && next <= Date.now() ? ["due"] : [],
      next, askAgainAt: null, failure: null, parked: [], databaseBytes: 0, isolate: "idle-host",
      build: this.env.EXECUTOR_APP_BUILD,
    };
  }
  async build() { return this.env.EXECUTOR_APP_BUILD; }
  async status() { return this.#status(); }
  async migrate() { return { applied: [], unknown: [] }; }
  async settle() { return { status: this.#status(), batch: null }; }
  async wake() {
    this.ctx.storage.kv.delete("wake-at");
    return { status: this.#status(), batch: null };
  }
  async fetch(request) {
    const wakeIn = new URL(request.url).searchParams.get("wakeIn");
    if (wakeIn !== null) this.ctx.storage.kv.put("wake-at", Date.now() + Number(wakeIn));
    return new Response("hello");
  }
}
`;

export interface IdleHost {
  readonly call: (
    wakeIn?: number,
  ) => Effect.Effect<{ readonly status: number; readonly at: number }>;
  readonly records: Effect.Effect<ReadonlyArray<Invocation>>;
}

export const idleHost = (limits: {
  readonly idleGapMs: number;
  readonly idleHoldMs: number;
}): Effect.Effect<IdleHost, never, Scope.Scope> =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(path.join(tmpdir(), "idle-host-"))),
      (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
    );
    const host = yield* startAppsHost({
      directory: path.join(directory, "host"),
      hostLimits: { ...defaultHostLimits, ...limits, wakeSpacingMs: 0, wakesPerHour: 100_000 },
    }).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
    const app = `app_idle_${crypto.randomUUID().slice(0, 8)}`;
    const build = `bld_${crypto.randomUUID().slice(0, 8)}`;
    yield* host
      .storeBuild(build, {
        mainModule: "copy.js",
        modules: { "copy.js": copyModule },
        url: `https://${app}.idle.invalid`,
        vendor: null,
      })
      .pipe(Effect.orDie);
    const deployed = yield* host.deploy(app, build, "organization:idle").pipe(Effect.orDie);
    if (!deployed.ok) return yield* Effect.die(new Error(JSON.stringify(deployed.error)));
    yield* host.deployed(app, build).pipe(Effect.orDie);
    const caller = { user: { id: "u1", name: "User u1" }, organization: { id: "idle" } };
    const call = (wakeIn?: number) =>
      Effect.gen(function* () {
        const at = Date.now();
        const query = wakeIn === undefined ? "" : `?wakeIn=${wakeIn}`;
        const response = yield* host
          .call(app, new Request(`https://${app}.idle.invalid/hello${query}`), caller, {
            via: "request",
          })
          .pipe(Effect.orDie);
        yield* Effect.promise(() => response.text());
        return { status: response.status, at };
      });
    const records = Effect.gen(function* () {
      const answer = yield* host
        .records(app, { op: "calls", filter: { limit: 500 } })
        .pipe(Effect.orDie);
      if (!answer.ok) return yield* Effect.die(new Error(JSON.stringify(answer.error)));
      return [...(answer.value as ReadonlyArray<Invocation>)].sort(
        (a, b) => a.startedAt - b.startedAt,
      );
    });
    return { call, records };
  });

export const pause = (ms: number) =>
  Effect.promise(() => new Promise<void>((done) => setTimeout(done, ms)));

export const letGos = (records: ReadonlyArray<Invocation>, after: number) =>
  records.filter((row) => row.name === "let go" && row.startedAt >= after);

export const starts = (records: ReadonlyArray<Invocation>, after: number) =>
  records.filter((row) => row.name === "starting" && row.startedAt >= after);
