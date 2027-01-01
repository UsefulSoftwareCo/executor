import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { emptyDatabase } from "@executor-js/lab";
import {
  AppId,
  createExecutor,
  makeExecutorStorage,
  OwnerId,
  runtimeAdapter,
  VersionId,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { recordedMessage } from "@executor-js/utils/recorded-message";
import { Cause, Deferred, Effect, ErrorReporter, Fiber, Layer, Redacted, type Scope } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import {
  appsHostPlane,
  appsHostRemovals,
  withAppsHost,
  type AppsHostOptions,
} from "../src/node/executor.ts";
import { makeDoorbell } from "../src/node/account-events.ts";
import { makeNewFormatAccounts, onePersonHost } from "../src/node/accounts.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { startAppsHost } from "../src/node/host-process.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import { recordPending } from "../src/node/storage.ts";

const owner = OwnerId.make("organization:acme");

const ledgerKey = "key-of-the-ledger";
const ledger = {
  name: "ledger",
  owner: "app",
  provider: {
    name: "Ledger",
    auth: {
      key: {
        type: "secrets",
        label: "API key",
        fields: {
          type: "object",
          properties: { api_key: { type: "string" } },
          required: ["api_key"],
        },
      },
    },
  },
};

const appModule = `
import { WorkerEntrypoint } from "cloudflare:workers";
const description = {
  contractVersion: 2, appsVersion: "2.0.0", effectVersion: "4.1.6", mcp: null,
  accounts: ${JSON.stringify([ledger])},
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
  async accountEvent(event, db) {
    const { name, owner, accountId, label } = event.account;
    if (event.kind === "unlinking" && label === "fails") throw new Error("The provider is away");
    if (event.kind === "unlinking" && label === "hangs")
      await new Promise((resolve) => setTimeout(resolve, 120000));
    const held = await this.env.EXECUTOR.accounts.token(
      { name, owner, accountId },
      { caller: null, invocation: event.invocation },
    );
    await report(this.env, db);
    return held.ok && held.value.token === "${ledgerKey}"
      ? { ok: true }
      : { ok: false, error: { reason: "HookFailed", message: JSON.stringify(held) } };
  }
  async serve(_request, db) { await report(this.env, db); return new Response("running"); }
}
`;

const sourceFor = (apps: string) => [
  { path: "package.json", content: `{"name":"notes","dependencies":{"apps":"${apps}"}}\n` },
  { path: "src/index.ts", content: "export default {};\n" },
];
const source = sourceFor("2.0.0");

type HostControl = Parameters<AppsHostOptions["start"]>[0];

type Step = "begin" | "start" | "finish";
type Unlinking = "works" | "fails" | "hangs";

export interface InstalledApp {
  readonly app: AppId;
  readonly name: string;
  readonly hasFiles: () => boolean;
  readonly answers: Effect.Effect<number, unknown>;
}

export interface HookRow {
  readonly kind: string;
  readonly state: string;
  readonly error: string | null;
}

export interface RemovalHost {
  readonly executor: Executor;
  readonly owner: OwnerId;
  readonly askToDelete: (app: AppId) => Effect.Effect<{ readonly leave: Effect.Effect<void> }>;
  readonly install: (name: string) => Effect.Effect<InstalledApp, unknown>;
  readonly listed: (
    app: AppId,
  ) => Effect.Effect<{ readonly deleting: boolean; readonly served: boolean } | undefined, unknown>;
  readonly served: (app: AppId) => Effect.Effect<boolean, unknown>;
  readonly redeploy: (app: AppId) => Effect.Effect<unknown, unknown>;
  readonly redeployToday: (app: AppId) => Effect.Effect<unknown, unknown>;
  readonly restore: (app: AppId) => Effect.Effect<unknown, unknown>;
  readonly rename: (app: AppId, name: string) => Effect.Effect<unknown, unknown>;
  readonly allowUpdates: (app: AppId) => Effect.Effect<unknown, unknown>;
  readonly deployBesideControl: (app: AppId) => Effect.Effect<unknown, unknown>;
  readonly restart: (app: AppId) => Effect.Effect<unknown, unknown>;
  readonly answersLikeAnOlderHost: Effect.Effect<void>;
  readonly hold: (step: Step) => Effect.Effect<{
    readonly reached: Effect.Effect<void>;
    readonly release: Effect.Effect<void>;
  }>;
  readonly failOnce: (step: Step) => Effect.Effect<void>;
  readonly tried: (step: Step) => number;
  readonly mayNotStart: Effect.Effect<{ readonly asked: () => number }>;
  readonly linkAccount: (app: AppId, unlinking?: Unlinking) => Effect.Effect<void, unknown>;
  readonly hooks: (app: AppId) => Effect.Effect<ReadonlyArray<HookRow>, unknown>;
  readonly keepsRemoved: Effect.Effect<{
    readonly begun: ReadonlyArray<unknown>;
    readonly saves: Effect.Effect<void>;
    readonly refusesAfterFirstFiles: Effect.Effect<void>;
    readonly held: () => number;
  }>;
  readonly giveBack: (app: AppId) => Effect.Effect<unknown, unknown>;
  readonly reportsLate: (app: AppId) => Effect.Effect<ReadonlyArray<string | undefined>, unknown>;
  readonly restarted: Effect.Effect<void, unknown>;
}

const made = <A, E>(use: (host: RemovalHost) => Effect.Effect<A, E, Scope.Scope>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const doorbell = makeDoorbell();
    const links = yield* makeNewFormatAccounts({
      sql,
      doorbell,
      subject: Effect.succeed("user_ana"),
      authorize: () => Effect.void,
    });
    const base: Executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter({} as never),
      hooks: {
        userLinks: () => Effect.succeed([]),
        appLinks: () => Effect.succeed([]),
        sourceActorLost: () => Effect.void,
        appResolving: () => Effect.succeed(new Set()),
        appsResolving: () => Effect.succeed([]),
        removalResolving: () => Effect.succeed(new Set()),
        accountsResolving: () => Effect.succeed(new Set()),
        connectionCompleting: () => Effect.void,
        appCreated: () => Effect.void,
        appRemoving: () => Effect.void,
        appAccountConnected: () => Effect.void,
        accountCreated: () => Effect.void,
        accountRemoving: () => Effect.void,
        newFormatAccounts: links,
      },
    } as never);
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(path.join(tmpdir(), "app-removal-"))),
      (directory) => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
    );
    const holds = new Map<
      string,
      { readonly reached: Deferred.Deferred<void>; readonly released: Deferred.Deferred<void> }
    >();
    const failing = new Set<string>();
    const tries: Array<string> = [];
    let keeping:
      | { begun: Array<unknown>; saves: boolean; held: number; refuses: "never" | "soon" | "now" }
      | undefined;
    let control: HostControl | undefined;
    let older = false;
    let mayStart = true;
    let startsAsked = 0;
    const running: AppsHost = yield* startAppsHost({
      directory,
      capabilities: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { pathname } = new URL(request.url, "http://control.internal");
        const step = /\/(?:removal|events)\/(begin|start|finish)$/u.exec(pathname)?.[1];
        if (keeping !== undefined && pathname.endsWith("/give-back"))
          return HttpServerResponse.jsonUnsafe({ ok: true, value: { left: false } });
        if (keeping?.refuses === "soon" && pathname.endsWith("/hold")) {
          keeping.refuses = "now";
          keeping.held += 1;
          return HttpServerResponse.empty({ status: 503 });
        }
        if (keeping !== undefined && pathname.endsWith("/hold"))
          return HttpServerResponse.jsonUnsafe({
            ok: true,
            value: { left: (keeping.held += 1) < 3 },
          });
        if (step !== undefined) {
          tries.push(step);
          if (failing.delete(step)) return HttpServerResponse.empty({ status: 503 });
          const hold = holds.get(step);
          if (hold !== undefined) {
            yield* Deferred.succeed(hold.reached, undefined);
            yield* Deferred.await(hold.released);
          }
        }
        if (keeping !== undefined && step === "begin") {
          keeping.begun.push(yield* request.json);
          if (keeping.refuses === "now") return HttpServerResponse.empty({ status: 503 });
          if (control !== undefined) yield* control.capabilities;
          return HttpServerResponse.jsonUnsafe({
            ok: true,
            value: { keep: true, saved: keeping.saves },
          });
        }
        return control === undefined
          ? HttpServerResponse.empty({ status: 503 })
          : yield* control.capabilities;
      }),
      onRestart: (restart, output) => control?.onRestart?.(restart, output),
      egress: { allowPrivateAppFetch: true },
    }).pipe(Effect.provide(NodeServices.layer));
    const executor = yield* withAppsHost({
      migrate: migrateAppsHost,
      markdown: markdownRefusals,
      start: (given) =>
        Effect.sync(() => {
          control = given;
          return {
            ...running,
            remove: (app) => (older ? Effect.succeed(undefined) : running.remove(app)),
          };
        }),
      sql,
      toolSearch: storage.toolSearch,
      appUrl: (app) => Effect.succeed(`https://${app.id}.app-removal.invalid`),
      identity: () => ({ user: { id: "executor" }, organization: { id: "acme" } }),
      accounts: {
        encryptionKey: Redacted.make("1".repeat(64)),
        accountsUrl: (app) => Effect.succeed(`https://executor.invalid/apps/${app}`),
        accountsPages: () => Effect.succeed((app) => `https://executor.invalid/apps/${app}`),
        doorbell,
        hostPolicy: { allowLoopbackHttp: true, privateReach: "allowed" } as never,
        startConnection: () => Effect.die(new Error("No account is connected in this test")),
        mayManage: () => Effect.succeed(true),
        connectionToken: () => Effect.succeed(false),
        links,
        members: onePersonHost,
        mayUse: () => Effect.succeed(true),
        mayStart: () =>
          Effect.sync(() => {
            startsAsked += 1;
            return mayStart;
          }),
      },
    })(base);
    yield* Effect.addFinalizer(() =>
      Effect.forEach(holds.values(), (hold) => Deferred.succeed(hold.released, undefined)),
    );
    const plane = yield* Effect.fromNullishOr(appsHostPlane(executor));
    yield* plane.host;
    let builds = 0;
    return yield* use({
      executor,
      owner,
      mayNotStart: Effect.sync(() => {
        mayStart = false;
        startsAsked = 0;
        return { asked: () => startsAsked };
      }),
      linkAccount: (app, unlinking = "works") =>
        Effect.gen(function* () {
          const requirement = yield* links.requirement({ id: app, owner }, ledger.name);
          if (requirement === undefined || requirement === null)
            return yield* Effect.die(new Error("The app declares no ledger"));
          const account = yield* base.managedAccounts.add({
            owner,
            provider: requirement.provider,
            method: "key",
            label: unlinking,
            fields: Redacted.make({ api_key: ledgerKey }),
          } as never);
          yield* links.linkExisting({
            app: { id: app, owner },
            requirement: ledger.name,
            account: account.id,
            subject: "user_ana",
          });
        }),
      hooks: (app) =>
        Effect.map(
          sql`select kind, state, last_error from apps_host_account_events
            where app = ${app} order by created_at, id`,
          (rows) =>
            rows.map((row) => ({
              kind: String(row["kind"]),
              state: String(row["state"]),
              error: row["last_error"] === null ? null : String(row["last_error"]),
            })),
        ),
      askToDelete: (app) =>
        Effect.map(Effect.forkDetach(executor.apps.remove({ app })), (asked) => ({
          leave: Fiber.interrupt(asked),
        })),
      install: (name) =>
        Effect.gen(function* () {
          const created = yield* executor.apps.create({ owner, name, files: source } as never);
          const app = AppId.make(created.id);
          const build = `bld_removal_${(builds += 1)}`;
          yield* running.storeBuild(build, {
            mainModule: "app.js",
            modules: { "app.js": appModule },
            url: `https://${app}.app-removal.invalid`,
            vendor: null,
            contractVersion: 2,
          });
          yield* recordPending({
            id: `dpl_${build}`,
            app,
            owner,
            build,
            sourceCommit: null,
            skills: [],
            createdAt: new Date(),
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          yield* running.deploy(app, build, owner);
          yield* plane.reconcile(app);
          const files = path.join(directory, "files", app);
          mkdirSync(path.join(files, "mail"), { recursive: true });
          for (let file = 0; file < 25; file++)
            writeFileSync(path.join(files, "mail", `${file}.txt`), `made-up message ${file}`);
          return {
            app,
            name,
            hasFiles: () => existsSync(files),
            answers: running
              .call(app, new Request(`https://${app}.app-removal.invalid/`), undefined)
              .pipe(Effect.map((response) => response.status)),
          };
        }),
      listed: (app) =>
        Effect.map(executor.apps.list({ owner }), (apps) => {
          const found = apps.find((candidate) => candidate.id === app);
          return found === undefined
            ? undefined
            : { deleting: found.deleting === true, served: found.hostDeployment !== undefined };
        }),
      served: (app) => Effect.map(plane.active(app), (active) => active !== undefined),
      redeploy: (app) => executor.apps.deploy({ app, owner, files: source } as never),
      redeployToday: (app) =>
        executor.apps.deploy({ app, owner, files: sourceFor("1.0.0") } as never),
      rename: (app, name) => executor.apps.rename({ app, owner, name } as never),
      allowUpdates: (app) => executor.apps.allowUpdates({ app, owner } as never),
      deployBesideControl: (app) => running.deploy(app, "bld_removal_1", owner),
      restart: (app) => running.restart(app),
      answersLikeAnOlderHost: Effect.sync(() => {
        older = true;
      }),
      restore: (app) =>
        executor.apps.activate({ app, owner, version: VersionId.make("dpl_bld_removal_1") }),
      hold: (step) =>
        Effect.gen(function* () {
          const hold = {
            reached: yield* Deferred.make<void>(),
            released: yield* Deferred.make<void>(),
          };
          holds.set(step, hold);
          return {
            reached: Deferred.await(hold.reached),
            release: Effect.suspend(() => {
              holds.delete(step);
              return Effect.asVoid(Deferred.succeed(hold.released, undefined));
            }),
          };
        }),
      failOnce: (step) => Effect.sync(() => void failing.add(step)),
      keepsRemoved: Effect.sync(() => {
        const kept = {
          begun: [] as Array<unknown>,
          saves: false,
          held: 0,
          refuses: "never" as "never" | "soon" | "now",
        };
        keeping = kept;
        return {
          begun: kept.begun,
          saves: Effect.sync(() => {
            kept.saves = true;
          }),
          refusesAfterFirstFiles: Effect.sync(() => {
            kept.refuses = "soon";
          }),
          held: () => kept.held,
        };
      }),
      giveBack: running.giveBack,
      tried: (step) => tries.filter((tried) => tried === step).length,
      reportsLate: (app) =>
        Effect.gen(function* () {
          const reports: Array<string | undefined> = [];
          const removals = yield* Effect.fromNullishOr(appsHostRemovals(executor));
          yield* removals
            .late(app, { step: "remove the app's files", failures: 6, since: 0 })
            .pipe(
              Effect.provide(
                ErrorReporter.layer([
                  ErrorReporter.make(
                    ({ cause }) => void reports.push(recordedMessage(Cause.squash(cause))),
                  ),
                ]),
              ),
            );
          return reports;
        }),
      restarted: running.restartHost ?? Effect.void,
    });
  });

export const withRemovalHost = <A, E>(
  use: (host: RemovalHost) => Effect.Effect<A, E, Scope.Scope>,
): Effect.Effect<A> =>
  Effect.promise(() =>
    Effect.runPromise(
      made(use).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(emptyDatabase(), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
        ),
        Effect.orDie,
      ),
    ),
  );

export const within = (step: Effect.Effect<void>, ms: number) =>
  Effect.promise(() =>
    Promise.race([
      Effect.runPromise(step).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
    ]),
  );

export const eventually = (condition: Effect.Effect<boolean, unknown>, seconds: number) =>
  Effect.gen(function* () {
    const until = Date.now() + seconds * 1_000;
    while (Date.now() < until) {
      if (yield* condition) return true;
      yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 200)));
    }
    return false;
  });
