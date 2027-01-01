import { Deferred, Effect, Fiber } from "effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withoutAccountsRoute } from "../src/node/capabilities.ts";
import { startAppsHost } from "../src/node/host-process.ts";
import { accountHookLimits, defaultHostLimits } from "../src/contracts/limits.ts";
import type { Invocation } from "../src/worker/records.ts";

export { accountHookLimits };

const appModule = `
import { WorkerEntrypoint } from "cloudflare:workers";
const description = {
  contractVersion: 2, appsVersion: "2.0.0", effectVersion: "4.1.6", mcp: null, accounts: [],
  settings: [], scheduledJobs: [], unknownReason: null, startFailure: null, publicPaths: [],
  http: { firstResponseMs: null },
};
const report = (env, db) =>
  db.report({
    nextWakeAt: null,
    pagesChanged: false,
    status: { failure: null, parked: [], build: env.EXECUTOR_APP_BUILD ?? null },
    batch: null,
  });
export default class extends WorkerEntrypoint {
  async describe() { return description; }
  async build() { return this.env.EXECUTOR_APP_BUILD ?? null; }
  async migrate(db) { await report(this.env, db); return { applied: [], unknown: [] }; }
  async wake(db) { await report(this.env, db); }
  async cleanup(db) { await report(this.env, db); }
  async eventsTaken(_through, db) { await report(this.env, db); }
  async accountEvent(_event, db) {
    await new Promise((resolve) => setTimeout(resolve, 120000));
    await report(this.env, db);
    return { ok: true };
  }
  async serve(_request, db) { await report(this.env, db); return new Response("hook-claims"); }
}
`;

const owner = "organization:org-hook-claims";

const pause = (ms: number) =>
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const claim = "2026-12-09 12:00:00.000001+00";

export interface StoreCall {
  readonly call: "start" | "release" | "result";
  readonly at: number;
  readonly claim?: string | undefined;
  readonly released?: boolean | undefined;
  readonly message?: string | undefined;
}

export interface HookClaimsOptions {
  readonly remainingMs: number | undefined;
  readonly restartDuringStart?: boolean | undefined;
  readonly releaseFailsFirst?: boolean | undefined;
}

export interface HookClaims {
  readonly claim: string;
  readonly calls: ReadonlyArray<StoreCall>;
  readonly hooks: ReadonlyArray<Invocation>;
}

const served = (options: HookClaimsOptions) =>
  Effect.gen(function* () {
    const app = `app_hook_claims_${crypto.randomUUID().slice(0, 8)}`;
    const calls: Array<StoreCall> = [];
    let pending = true;
    let releases = 0;
    const startReached = yield* Deferred.make<void>();
    const startGate = yield* Deferred.make<void>();
    const event = {
      id: "evt_hook_claims",
      kind: options.remainingMs === undefined ? "linked" : "unlinking",
      cause: options.remainingMs === undefined ? "link" : "unlink",
      account: {
        name: "ledger",
        owner: { kind: "user", userId: "user_1" },
        accountId: "acc_1",
        label: "Ledger account",
        externalId: null,
      },
    };
    const capabilities = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const route = /\/events\/(due|start|release|result)$/u.exec(
        new URL(request.url, "http://control.internal").pathname,
      )?.[1];
      if (route === undefined) return yield* withoutAccountsRoute;
      const body = (yield* request.json) as {
        readonly claim?: string;
        readonly result?: { readonly error?: { readonly message?: string } };
      };
      switch (route) {
        case "due":
          return HttpServerResponse.jsonUnsafe({ events: pending ? [event] : [], next: null });
        case "start": {
          const first = calls.every((call) => call.call !== "start");
          calls.push({ call: "start", at: Date.now() });
          if (!pending || !first) return HttpServerResponse.jsonUnsafe({ deliver: false });
          if (options.restartDuringStart === true) {
            yield* Deferred.succeed(startReached, undefined);
            yield* Deferred.await(startGate);
          }
          return HttpServerResponse.jsonUnsafe({
            deliver: true,
            claim,
            ...(options.remainingMs === undefined ? {} : { remainingMs: options.remainingMs }),
          });
        }
        case "release": {
          releases += 1;
          if (options.releaseFailsFirst === true && releases === 1) {
            calls.push({ call: "release", at: Date.now(), claim: body.claim, released: false });
            return HttpServerResponse.jsonUnsafe({
              ok: false,
              error: { reason: "Unavailable", message: "Executor could not read its saved data" },
            });
          }
          const released = pending && body.claim === claim;
          pending = false;
          calls.push({ call: "release", at: Date.now(), claim: body.claim, released });
          return HttpServerResponse.jsonUnsafe({ released });
        }
        default:
          pending = false;
          calls.push({
            call: "result",
            at: Date.now(),
            claim: body.claim,
            message: body.result?.error?.message,
          });
          return HttpServerResponse.jsonUnsafe({ next: null });
      }
    });
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(path.join(tmpdir(), "hook-claims-"))),
      (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
    );
    const host = yield* startAppsHost({
      directory,
      capabilities,
      hostLimits: { ...defaultHostLimits, wakeSpacingMs: 0, wakesPerHour: 100_000 },
      egress: { allowPrivateAppFetch: true },
    }).pipe(Effect.provide(NodeServices.layer));
    yield* host.storeBuild("bld_hook_claims", {
      mainModule: "app.js",
      modules: { "app.js": appModule },
      url: `https://${app}.hook-claims.invalid`,
      vendor: null,
      contractVersion: 2,
    });
    yield* host.deploy(app, "bld_hook_claims", owner);
    yield* host.deployed(app, "bld_hook_claims");
    yield* host.events(app);
    if (options.restartDuringStart === true) {
      yield* Deferred.await(startReached);
      const restarting = yield* Effect.forkChild(host.restart(app));
      // external: the restart reaches the app host over workerd RPC, which gives no signal
      // when its hooks are paused; this waits well past that local round trip.
      yield* pause(1_000);
      yield* Deferred.succeed(startGate, undefined);
      yield* Fiber.join(restarting);
    }
    const settledBy = Date.now() + accountHookLimits.hookMs / 2;
    while (Date.now() < settledBy && pending) yield* pause(100);
    yield* pause(1_000);
    const records = yield* host.records(app, { op: "calls", filter: {} } as never);
    const hooks = records.ok
      ? (records.value as ReadonlyArray<Invocation>).filter((row) => row.kind === "hook")
      : [];
    return { claim, calls: [...calls], hooks } satisfies HookClaims;
  });

export const hookClaims = (options: HookClaimsOptions) =>
  Effect.promise(() => Effect.runPromise(Effect.scoped(served(options)).pipe(Effect.orDie)));
