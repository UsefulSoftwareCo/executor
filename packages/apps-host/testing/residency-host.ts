import { Effect } from "effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAppsHost } from "../src/node/host-process.ts";
import { defaultHostLimits } from "../src/contracts/limits.ts";
import type { Invocation } from "../src/worker/records.ts";

const appModule = `
import { WorkerEntrypoint } from "cloudflare:workers";
let instanceId = null;
let calls = 0;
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
  async describe() {
    return description;
  }
  async build() {
    return this.env.EXECUTOR_APP_BUILD ?? null;
  }
  async migrate(db) {
    await report(this.env, db);
    return { applied: [], unknown: [] };
  }
  async wake(db) {
    await report(this.env, db);
  }
  async eventsTaken() {}
  async serve(request, db) {
    const url = new URL(request.url);
    const delay = Number(url.searchParams.get("delay") ?? "0");
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    await report(this.env, db);
    if (url.pathname === "/identity") {
      instanceId ??= crypto.randomUUID();
      calls += 1;
      return Response.json({
        app: this.env.EXECUTOR_APP_ID,
        build: this.env.EXECUTOR_APP_BUILD,
        instanceId,
        calls,
      });
    }
    return new Response("not found", { status: 404 });
  }
}
`;

export interface IdentityReply {
  readonly app: string;
  readonly build: string;
  readonly instanceId: string;
  readonly calls: number;
}

export const makeResidencyHost = (options: {
  readonly appWorkers?: number | null | undefined;
  readonly appWorkerIdleSeconds?: number | null | undefined;
  readonly loader?: "unnamed" | "named" | undefined;
}) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(path.join(tmpdir(), "apps-host-residency-"))),
      (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
    );
    const lines: Array<string> = [];
    const host = yield* startAppsHost({
      directory,
      loader: options.loader ?? "unnamed",
      appWorkers: options.appWorkers,
      appWorkerIdleSeconds: options.appWorkerIdleSeconds,
      hostLimits: { ...defaultHostLimits, wakeSpacingMs: 0, wakesPerHour: 100_000 },
      egress: { allowPrivateAppFetch: true },
      onOutput: (line) => lines.push(line),
    }).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

    const caller = { user: { id: "u1", name: "User u1" }, organization: { id: "local" } };

    const deployApp = (label: string) =>
      Effect.gen(function* () {
        const app = `app_res_${label}_${crypto.randomUUID().slice(0, 8)}`;
        const build = `bld_${crypto.randomUUID().slice(0, 8)}`;
        yield* host
          .storeBuild(build, {
            mainModule: "app.js",
            modules: { "app.js": appModule },
            url: `https://${app}.test.invalid`,
            vendor: null,
            contractVersion: 2,
          })
          .pipe(Effect.orDie);
        const deployed = yield* host.deploy(app, build, "organization:local").pipe(Effect.orDie);
        if (!deployed.ok) return yield* Effect.die(new Error(JSON.stringify(deployed.error)));
        yield* host.deployed(app, build).pipe(Effect.orDie);
        return { app, build };
      });

    const identity = async (app: string, delayMs = 0): Promise<IdentityReply> => {
      const response = await Effect.runPromise(
        host.call(
          app,
          new Request(`https://${app}.test.invalid/identity?delay=${delayMs}`),
          caller,
          { via: "request" },
        ),
      );
      if (response.status !== 200)
        throw new Error(`identity failed: ${response.status} ${await response.text()}`);
      return (await response.json()) as IdentityReply;
    };

    const records = async (app: string): Promise<ReadonlyArray<Invocation>> => {
      const answer = await Effect.runPromise(
        host.records(app, { op: "calls", filter: { limit: 500 } }).pipe(Effect.orDie),
      );
      if (!answer.ok) throw new Error(JSON.stringify(answer.error));
      return [...(answer.value as ReadonlyArray<Invocation>)].sort(
        (a, b) => a.startedAt - b.startedAt,
      );
    };

    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    return { deployApp, identity, records, pause, output: () => lines.join("\n") };
  });
