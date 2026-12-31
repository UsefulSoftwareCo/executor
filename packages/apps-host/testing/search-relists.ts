import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { makeControlledClock } from "@executor-js/lab";
import type { McpBackend } from "@executor-js/mcp";
import {
  AppId,
  AppNotDeployed,
  makeExecutorStorage,
  ToolName,
  type Executor,
} from "@executor-js/sdk/core";
import { Clock, Effect, Fiber, Layer, Schema, type Scope } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import type { AppDescription } from "../../apps-next/src/contract.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { makeControlPlane } from "../src/node/control-plane.ts";
import { AppsHostPlane } from "../src/node/executor.ts";
import { appsHostBackend } from "../src/node/gateway.ts";
import { AppsHostUnavailable } from "../src/contracts/errors.ts";
import { AppHostUnanswered } from "../src/contracts/host-api.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { relistTurnLimits } from "../src/node/relist-turns.ts";
import { OnlyKeptListings } from "../src/node/request-deployments.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

const Greet = Tool.make("greet", {
  description: "Greets the caller",
  parameters: Schema.Struct({ name: Schema.String }),
  success: Schema.String,
}).annotate(Tool.Readonly, true);
const Greeter = Toolkit.make(Greet);

const appServer = McpServer.toolkit(Greeter).pipe(
  Layer.provide(Greeter.toLayer({ greet: ({ name }) => Effect.succeed(`hello ${name}`) })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "greeter",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const description: AppDescription = {
  contractVersion: 2,
  appsVersion: "2.0.0-next.4",
  effectVersion: "4.1.4",
  mcp: { path: "/mcp", name: "greeter", version: "1.0.0", instructions: null },
  accounts: [],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
  http: { firstResponseMs: null },
};

const notToday = ({ app }: { readonly app: AppId }) => Effect.fail(new AppNotDeployed({ app }));

const accounts = { app: {} };
const listingMs = 30;

export interface Kept {
  readonly build: string;
  readonly fresh: boolean;
}

export interface StaleApps {
  readonly apps: ReadonlyArray<AppId>;
  readonly search: Effect.Effect<void, unknown>;
  readonly connect: Effect.Effect<void, unknown>;
  readonly describe: (app: AppId) => Effect.Effect<ReadonlyArray<string>, unknown>;
  readonly page: (app: AppId) => Effect.Effect<ReadonlyArray<string>, unknown>;
  readonly forgetLists: Effect.Effect<void, unknown>;
  readonly call: (app: AppId) => Effect.Effect<unknown, unknown>;
  readonly callWithoutEnd: (app: AppId) => Effect.Effect<void, never, Scope.Scope>;
  readonly cutCall: (app: AppId, whenSent: boolean) => Effect.Effect<void>;
  readonly hangListing: (app: AppId) => void;
  readonly hostIs: (state: "down" | "up") => void;
  readonly deploy: (app: AppId) => Effect.Effect<string, unknown>;
  readonly remove: (app: AppId) => Effect.Effect<void, unknown>;
  readonly makeStale: Effect.Effect<void, unknown>;
  readonly kept: Effect.Effect<Readonly<Record<string, Kept>>, unknown>;
  readonly queued: () => number;
  readonly unfinished: () => number;
  readonly untilFinished: Effect.Effect<void>;
  readonly finish: Effect.Effect<void>;
  readonly started: () => ReadonlyArray<AppId>;
  readonly untilStarted: (count: number) => Effect.Effect<void>;
  readonly untilListed: (count: number) => Effect.Effect<void>;
  readonly mostAtOnce: () => number;
  readonly untilAsleep: (millis: number) => Effect.Effect<void, unknown>;
  readonly pass: (millis: number) => Effect.Effect<void>;
  readonly passInSteps: (millis: number) => Effect.Effect<void>;
}

type Lists = "for everyone" | "for each member";

const makeStaleApps = (count: number, lists: Lists) =>
  Effect.gen(function* () {
    const clock = yield* makeControlledClock(yield* TestClock.withLive(Clock.currentTimeMillis));
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* migrateAppsHost;
    const served = yield* Effect.acquireRelease(
      Effect.sync(() => HttpRouter.toWebHandler(appServer, { disableLogger: true })),
      (handler) => Effect.promise(() => handler.dispose()),
    );

    const started: Array<AppId> = [];
    const listed: Array<AppId> = [];
    const hungListings = new Set<string>();
    const hungCalls = new Set<string>();
    let listing = 0;
    let most = 0;
    let held = 0;
    let queued = 0;
    let unfinished = 0;
    let deploys = 0;
    let down = false;
    const builds = new Map<string, string>();
    const never = new Promise<Response>(() => undefined);
    const answer = async (app: AppId, request: Request, caller: unknown) => {
      const { id, method } = (await request.clone().json()) as {
        readonly id?: unknown;
        readonly method?: unknown;
      };
      if (method === "tools/call" && hungCalls.has(app)) {
        held += 1;
        return never;
      }
      if (method !== "tools/list") return served.handler(request);
      if (lists === "for each member" && caller === undefined)
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32001, message: "Sign in first", data: { reason: "caller-required" } },
        });
      started.push(app);
      listing += 1;
      most = Math.max(most, listing);
      if (hungListings.has(app)) return never;
      const response = await served.handler(request);
      const text = await response.text();
      await new Promise((resolve) => setTimeout(resolve, listingMs));
      listing -= 1;
      listed.push(app);
      return new Response(text.replace("Greets the caller", `Greets from ${builds.get(app)}`), {
        status: response.status,
        headers: { "content-type": response.headers.get("content-type") ?? "" },
      });
    };
    const scope = yield* Effect.scope;
    const plane = yield* makeControlPlane({
      host: Effect.succeed({
        fetchFor:
          (app: string, caller: unknown) => (input: RequestInfo | URL, init?: RequestInit) =>
            down
              ? Promise.reject(new AppHostUnanswered("The app host is restarting"))
              : answer(AppId.make(app), new Request(input, init), caller),
        records: () => Effect.succeed({ ok: true, value: undefined }),
        running: (app: string) =>
          Effect.suspend(() =>
            down
              ? Effect.fail(new AppsHostUnavailable({ message: "The app host is restarting" }))
              : Effect.succeed({ build: builds.get(app), description }),
          ),
        deployed: () => Effect.void,
        remove: () => Effect.void,
        prune: () => Effect.succeed({ removed: 0 }),
      } as unknown as AppsHost),
      sql,
      toolSearch: storage.toolSearch,
      appUrl: () => Effect.succeed("https://app.example"),
      identity: (owner) => ({ user: { id: owner }, organization: { id: "organization" } }),
      relistTurns: relistTurnLimits,
      background: (work) =>
        Effect.suspend(() => {
          queued += 1;
          unfinished += 1;
          return Effect.asVoid(
            Effect.forkIn(
              Effect.ensuring(
                Effect.provideService(work, Clock.Clock, clock.clock),
                Effect.sync(() => {
                  unfinished -= 1;
                }),
              ),
              scope,
            ),
          );
        }),
    }).pipe(Effect.provideService(Clock.Clock, clock.clock));

    const deploy = (app: AppId) =>
      Effect.gen(function* () {
        const build = `build_${app}_${++deploys}`;
        yield* sql`insert into apps_host_deployments (id, app, owner, build, description, tools,
            skills, status)
          values (${`dpl_${build}`}, ${app}, 'org_relists', ${build},
            ${JSON.stringify(description)}::jsonb, '[]'::jsonb, '[]'::jsonb, 'pending')`;
        builds.set(app, build);
        yield* plane.reconcile(app);
        return build;
      });
    const apps = Array.from({ length: count }, (_, index) => AppId.make(`app_${index}`));
    for (const app of apps) {
      yield* sql`insert into executor_apps (id, code, repository, owner, name, active_deployment,
          copied_from, created_at, slug)
        values (${app}, ${`code_${app}`}, null, 'org_relists', ${app}, null, null, now(), ${app})`;
      yield* deploy(app);
    }
    const present = () => apps.filter((app) => builds.has(app));
    const rows = () =>
      present().map((app) => ({ id: app, name: app, slug: app, activeVersion: null }));
    const backend = () =>
      appsHostBackend(
        Object.assign({} as Executor, {
          apps: { list: () => Effect.sync(rows) },
          [AppsHostPlane]: plane,
        }),
        {
          listApps: () => Effect.sync(rows),
          listTools: notToday,
          searchableTools: notToday,
          callTool: notToday,
        } as unknown as McpBackend<Error>,
        {
          restrict: (restricted) => restricted,
          caller: Effect.succeed({ user: { id: "member" }, organization: { id: "organization" } }),
        },
      );
    const search = Effect.suspend(() => {
      const searching = backend();
      return Effect.forEach(present(), (app) => searching.searchableTools({ app, accounts }), {
        concurrency: "unbounded",
        discard: true,
      });
    });
    const connect = Effect.forEach(
      ["prompts", "resources", "resourceTemplates"] as const,
      (list) =>
        Effect.flatMap(Effect.fromNullishOr(backend().nativeApps), (native) => native[list]),
      { discard: true },
    );
    if (lists === "for each member") yield* search;
    const makeStale = Effect.gen(function* () {
      const before = new Date((yield* clock.now) - 10 * 60_000);
      yield* sql`update apps_host_deployments set listed_at = ${before}, refreshed_at = null`;
      yield* sql`update apps_host_member_lists set listed_at = ${before}, refreshed_at = null`;
    });
    yield* makeStale;
    started.length = 0;
    listed.length = 0;
    most = 0;
    queued = 0;
    const giveUp = <A, E>(wait: Effect.Effect<A, E>) =>
      wait.pipe(Effect.timeoutOption("20 seconds"), TestClock.withLive, Effect.asVoid);
    const until = (reached: () => boolean) =>
      giveUp(
        Effect.gen(function* () {
          while (!reached()) yield* Effect.sleep("5 millis");
        }),
      );
    const call = (app: AppId) =>
      backend().callTool({ app, tool: ToolName.make("greet"), input: { name: "Ada" } });
    const step = (millis: number) =>
      Effect.andThen(TestClock.adjust(millis), TestClock.withLive(Effect.sleep("10 millis")));
    const describe = (app: AppId) =>
      Effect.map(backend().listTools({ app, accounts }), ({ items }) =>
        items.map((tool) => String(tool.name)),
      );
    const stale: StaleApps = {
      apps,
      search,
      connect,
      describe,
      page: (app) => Effect.provideService(describe(app), OnlyKeptListings, true),
      forgetLists:
        lists === "for each member"
          ? Effect.asVoid(sql`delete from apps_host_member_lists`)
          : Effect.asVoid(sql`update apps_host_deployments set listed_at = null`),
      call,
      callWithoutEnd: (app) =>
        Effect.gen(function* () {
          hungCalls.add(app);
          yield* Effect.forkScoped(call(app));
          yield* until(() => held > 0);
        }),
      cutCall: (app, whenSent) =>
        Effect.gen(function* () {
          const before = held;
          if (whenSent) hungCalls.add(app);
          const cut = yield* Effect.forkScoped(call(app));
          if (whenSent) yield* until(() => held > before);
          yield* Fiber.interrupt(cut);
          hungCalls.delete(app);
        }).pipe(Effect.scoped),
      hangListing: (app) => hungListings.add(app),
      hostIs: (state) => {
        down = state === "down";
      },
      deploy,
      remove: (app) =>
        Effect.andThen(
          Effect.sync(() => builds.delete(app)),
          plane.remove(app),
        ),
      makeStale,
      kept: Effect.gen(function* () {
        const now = yield* clock.now;
        const rows = yield* sql`select d.app, d.tools, d.listed_at from apps_host_active a
          join apps_host_deployments d on d.id = a.deployment`;
        return Object.fromEntries(
          rows.map((row) => [
            String(row.app),
            {
              build: /Greets from (\w+)/u.exec(JSON.stringify(row.tools))?.[1] ?? "",
              fresh: new Date(String(row.listed_at)).getTime() > now - 5 * 60_000,
            },
          ]),
        );
      }),
      queued: () => queued,
      unfinished: () => unfinished,
      untilFinished: until(() => unfinished === 0),
      finish: Effect.gen(function* () {
        for (let tries = 0; unfinished > 0 && tries < 4_000; tries++)
          yield* step(relistTurnLimits.quietMs);
      }),
      started: () => started,
      untilStarted: (wanted) => until(() => started.length >= wanted),
      untilListed: (wanted) => until(() => listed.length >= wanted),
      mostAtOnce: () => most,
      untilAsleep: (millis) => giveUp(clock.sleeping(millis)),
      pass: TestClock.adjust,
      passInSteps: (millis) =>
        Effect.gen(function* () {
          for (let passed = 0; passed < millis; passed += 100) yield* step(100);
        }),
    };
    return stale;
  });

export const staleApps = (count: number, lists: Lists = "for everyone") =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    );
    return yield* makeStaleApps(count, lists).pipe(Effect.provideContext(services));
  });

export const withStaleApps = <A, E>(
  count: number,
  use: (stale: StaleApps) => Effect.Effect<A, E, Scope.Scope>,
  lists: Lists = "for everyone",
): Effect.Effect<A, unknown> => Effect.scoped(Effect.flatMap(staleApps(count, lists), use));
