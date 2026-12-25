import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { McpBackend, NativeListing } from "@executor-js/mcp";
import {
  AppId,
  OwnerId,
  ToolName,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type App,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schema,
  type Scope,
} from "effect";
import { McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import type { AppDescription } from "../../apps-next/src/contract.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { makeControlPlane } from "../src/node/control-plane.ts";
import { AppsHostPlane } from "../src/node/executor.ts";
import { appsHostBackend } from "../src/node/gateway.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import { recordPending } from "../src/node/storage.ts";

const owner = OwnerId.make("organization:acme");

// external: the database keeps its own time, so the product's clock starts after it: only the database then says whether a listing claimed a minute ago is still running.
const startsAt = 2_208_988_800_000;
const aSecondLater = TestClock.adjust("1 second");

export const lists = {
  "prompts/list": "prompts",
  "resources/list": "resources",
  "resources/templates/list": "resourceTemplates",
} as const;
export type ListMethod = keyof typeof lists;
export const listMethods = Object.keys(lists) as ReadonlyArray<ListMethod>;

export interface Serving {
  readonly tools: ReadonlyArray<string>;
  readonly toolsNeedMember?: boolean | undefined;
  readonly prompts?: boolean | "members" | undefined;
  readonly resources?: boolean | undefined;
  readonly skill?: boolean | undefined;
}

const toolsOf = (names: ReadonlyArray<string>) => {
  const toolkit = Toolkit.make(
    ...names.map((name) =>
      Tool.make(name, { description: `Runs ${name}`, success: Schema.String }).annotate(
        Tool.Readonly,
        true,
      ),
    ),
  );
  return McpServer.toolkit(toolkit).pipe(
    Layer.provide(
      toolkit.toLayer(Object.fromEntries(names.map((name) => [name, () => Effect.succeed(name)]))),
    ),
  );
};

const promptsOf = (member: string) =>
  McpServer.prompt({ name: `greeting-for-${member}`, content: () => Effect.succeed("Hello.") });

const resourcesOf = (member: string) =>
  Layer.mergeAll(
    McpServer.resource({
      uri: `note://${member}`,
      name: "A note",
      content: Effect.succeed("Water the plants."),
    }),
    McpServer.resource`note://archive/${McpSchema.param("day", Schema.String)}`({
      name: "A day's note",
      content: () => Effect.succeed("Water the plants."),
    }),
  );

const nobody = "nobody";

const packagedSkill = McpServer.skill({
  uri: "skill://refunds/SKILL.md",
  files: { "SKILL.md": "---\nname: refunds\ndescription: Refund a payment.\n---\n\nAsk first.\n" },
});

const appServer = (serving: Serving, member: string) =>
  Layer.mergeAll(
    toolsOf(serving.tools),
    serving.prompts === true || (serving.prompts === "members" && member !== nobody)
      ? promptsOf(member)
      : Layer.empty,
    serving.resources === true ? resourcesOf(member) : Layer.empty,
    serving.skill === true ? packagedSkill : Layer.empty,
  ).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "manual",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

const memberRequired = (id: unknown) =>
  Response.json({
    jsonrpc: "2.0",
    id,
    error: {
      code: -32001,
      message: "Listing this app's tools needs a member's account",
      data: { reason: "caller-required", prefix: null },
    },
  });

const description: AppDescription = {
  contractVersion: 2,
  appsVersion: "2.0.0-next.4",
  effectVersion: "4.1.4",
  mcp: { path: "/mcp", name: "manual", version: "1.0.0", instructions: null },
  accounts: [],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
  http: { firstResponseMs: null },
};

export interface Asked {
  readonly app: string;
  readonly method: string;
  readonly member: string | undefined;
}

export interface ListsApp {
  readonly app: AppId;
  readonly deploy: (serving: Serving) => Effect.Effect<void, unknown>;
  readonly deployUnready: Effect.Effect<void, unknown>;
  readonly serve: (serving: Serving) => Effect.Effect<void>;
  readonly stop: Effect.Effect<void>;
  readonly settingsChanged: Effect.Effect<void, unknown>;
  readonly whileListed: (
    request: Effect.Effect<unknown, unknown>,
    meanwhile: Effect.Effect<unknown, unknown>,
  ) => Effect.Effect<void, unknown>;
  readonly describedAs: (description: unknown) => Effect.Effect<void, unknown>;
  readonly description: Effect.Effect<unknown, unknown>;
  readonly age: Effect.Effect<void, unknown>;
  readonly remove: Effect.Effect<void, unknown>;
}

export interface ListsHost {
  readonly install: (name: string) => Effect.Effect<ListsApp, unknown>;
  readonly as: (member: string, closed?: ReadonlyArray<AppId>) => McpBackend<Error>;
  readonly list: (
    backend: McpBackend<Error>,
    method: ListMethod,
  ) => Effect.Effect<Readonly<Record<string, ReadonlyArray<string>>>, unknown>;
  readonly toolNames: (
    backend: McpBackend<Error>,
    app: AppId,
  ) => Effect.Effect<ReadonlyArray<string>, unknown>;
  readonly searchedNames: (app: AppId) => Effect.Effect<ReadonlyArray<string>, unknown>;
  readonly call: (
    backend: McpBackend<Error>,
    app: AppId,
    tool: string,
  ) => Effect.Effect<unknown, unknown>;
  readonly mostListedAtOnce: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<number, E>;
  readonly askedDuring: <A, E>(
    work: Effect.Effect<A, E>,
  ) => Effect.Effect<{ readonly value: A; readonly asked: ReadonlyArray<Asked> }, E>;
}

interface Running {
  readonly build: string;
  readonly answer: (request: Request, member: string | undefined) => Promise<Response>;
}

class RequestWork extends Context.Reference<Array<Fiber.Fiber<void>>>(
  "undeclared-lists/RequestWork",
  { defaultValue: () => [] },
) {}

const withItsWork = <A, E>(request: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const started: Array<Fiber.Fiber<void>> = [];
    const finished: Effect.Effect<void> = Effect.suspend(() => {
      const next = started.shift();
      return next === undefined ? Effect.void : Effect.andThen(Fiber.await(next), finished);
    });
    return Effect.ensuring(Effect.provideService(request, RequestWork, started), finished);
  });

const notStarted = () => Promise.resolve(new Response("The app could not start", { status: 503 }));

const named = ({ items }: NativeListing) =>
  items.map((item) => String(item["uri"] ?? item["uriTemplate"] ?? item["name"]));

export const withListsHost = <A, E>(
  use: (host: ListsHost) => Effect.Effect<A, E, Scope.Scope>,
): Effect.Effect<A, unknown> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(startsAt);
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* migrateAppsHost;
    const executor: Executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter({} as never),
    } as never);

    const running = new Map<string, Running>();
    const described = new Map<string, AppDescription>();
    const asked: Array<Asked> = [];
    const held = new Map<
      string,
      { readonly reached: Deferred.Deferred<void>; readonly released: Deferred.Deferred<void> }
    >();
    const listing = { now: 0, most: 0, statements: 0 };
    const servers: Array<{ readonly dispose: () => Promise<void> }> = [];
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => Promise.all(servers.map((server) => server.dispose()))),
    );
    const host = {
      fetchFor:
        (app: string, caller: { readonly user: { readonly id: string } } | undefined) =>
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const { method } = (await request.clone().json()) as { readonly method: string };
          const member = caller?.user.id;
          asked.push({ app, method, member });
          const answered = (running.get(app)?.answer ?? notStarted)(request, member);
          if (member !== undefined || method !== "tools/list") return answered;
          listing.now += 1;
          listing.most = Math.max(listing.most, listing.now);
          const hold = held.get(app);
          held.delete(app);
          if (hold !== undefined)
            await Effect.runPromise(
              Effect.andThen(
                Deferred.succeed(hold.reached, undefined),
                Deferred.await(hold.released),
              ),
            );
          for (let ran = 0; ran < listing.statements; ran++)
            await Effect.runPromise(Effect.asVoid(sql`select 1`));
          listing.now -= 1;
          return answered;
        },
      restart: () => Effect.void,
      records: () => Effect.succeed({ ok: true, value: undefined }),
      running: (app: string) =>
        Effect.succeed({ build: running.get(app)?.build, description: described.get(app) }),
      deployed: () => Effect.void,
      remove: (app: string) => Effect.sync(() => running.delete(app)),
      pruneBuilds: () => Effect.succeed({ kept: 0, removed: 0, removedBytes: 0 }),
    } as unknown as AppsHost;
    const scope = yield* Effect.scope;
    const plane = yield* makeControlPlane({
      host: Effect.succeed(host),
      sql,
      toolSearch: storage.toolSearch,
      appUrl: () => Effect.succeed("https://manual.example"),
      identity: (id) => ({ user: { id }, organization: { id: "organization" } }),
      background: (work) =>
        Effect.flatMap(RequestWork, (started) =>
          Effect.map(Effect.forkIn(work, scope), (fiber) => void started.push(fiber)),
        ),
    });
    const hosted = { ...executor, [AppsHostPlane]: plane } as Executor;
    const today = {
      listApps: (input) => executor.apps.list(input ?? {}),
      listTools: (input, options) => executor.tools.list(input, options),
      callTool: (input, options) => executor.tools.call(input, options),
    } satisfies Partial<McpBackend<Error>>;

    const install = (name: string) =>
      Effect.gen(function* () {
        const created: App = yield* executor.apps.create({
          owner,
          name,
          files: [{ path: "src/index.ts", content: "export default {};\n" }],
        } as never);
        const app = AppId.make(created.id);
        let builds = 0;
        const activate = (build: string, mcp: AppDescription["mcp"]) =>
          Effect.gen(function* () {
            described.set(app, { ...description, mcp });
            yield* recordPending({
              id: `dpl_${build}`,
              app,
              owner,
              build,
              sourceCommit: null,
              skills: [],
              createdAt: new Date(yield* Clock.currentTimeMillis),
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
            yield* withItsWork(plane.reconcile(app));
          });
        const nextBuild = () => `bld_${app}_${(builds += 1)}`;
        const start = (build: string, serving: Serving) =>
          Effect.sync(() => {
            const serverFor = (member: string) => {
              const web = HttpRouter.toWebHandler(appServer(serving, member), {
                disableLogger: true,
              });
              servers.push(web);
              return web;
            };
            const byMember = new Map<string, ReturnType<typeof serverFor>>();
            running.set(app, {
              build,
              answer: async (request, member) => {
                const { id, method } = (await request.clone().json()) as {
                  readonly id: unknown;
                  readonly method: string;
                };
                if (
                  serving.toolsNeedMember === true &&
                  member === undefined &&
                  method === "tools/list"
                )
                  return memberRequired(id);
                const key = member ?? nobody;
                const server = byMember.get(key) ?? serverFor(key);
                byMember.set(key, server);
                return server.handler(request);
              },
            });
          });
        return {
          app,
          deploy: (serving) =>
            Effect.suspend(() => {
              const build = nextBuild();
              return Effect.andThen(start(build, serving), activate(build, description.mcp));
            }),
          deployUnready: Effect.suspend(() => {
            const build = nextBuild();
            running.set(app, { build, answer: notStarted });
            return activate(build, "unknown");
          }),
          serve: (serving) =>
            Effect.andThen(
              aSecondLater,
              Effect.suspend(() => start(running.get(app)?.build ?? nextBuild(), serving)),
            ),
          stop: Effect.sync(() => {
            const live = running.get(app);
            if (live !== undefined) running.set(app, { ...live, answer: notStarted });
          }),
          settingsChanged: withItsWork(plane.settingsChanged(app)),
          whileListed: (request, meanwhile) =>
            Effect.gen(function* () {
              const hold = {
                reached: yield* Deferred.make<void>(),
                released: yield* Deferred.make<void>(),
              };
              held.set(app, hold);
              const requested = yield* Effect.forkChild(request);
              yield* Deferred.await(hold.reached);
              yield* meanwhile;
              yield* aSecondLater;
              yield* Deferred.succeed(hold.released, undefined);
              yield* Fiber.join(requested);
            }),
          describedAs: (replaced) =>
            sql`update apps_host_deployments set description = ${JSON.stringify(replaced)}::jsonb
              where app = ${app} and status = 'active'`,
          description: Effect.map(plane.active(app), (deployment) => deployment?.description),
          age: sql`update apps_host_deployments set listed_at = listed_at - interval '6 minutes',
              refreshed_at = refreshed_at - interval '6 minutes'
              where app = ${app} and status = 'active'`,
          remove: Effect.andThen(plane.remove(app), executor.apps.remove({ app, owner })),
        } satisfies ListsApp;
      });

    return yield* use({
      install,
      as: (id, closed = []) =>
        appsHostBackend(hosted, today as unknown as McpBackend<Error>, {
          restrict: (backend) => ({
            ...backend,
            listApps: (input) =>
              Effect.map(backend.listApps(input), (apps) =>
                apps.filter((app) => !closed.includes(app.id)),
              ),
          }),
          caller: Effect.succeed({ user: { id }, organization: { id: "organization" } }),
        }),
      list: (backend, method) =>
        Effect.gen(function* () {
          const native = yield* Effect.fromNullishOr(backend.nativeApps);
          const answered = yield* withItsWork(native[lists[method]]);
          return Object.fromEntries(
            answered.flatMap((listing) =>
              listing.items.length === 0 ? [] : [[listing.app, named(listing)]],
            ),
          );
        }),
      toolNames: (backend, app) =>
        Effect.map(withItsWork(backend.listTools({ app })), ({ items }) =>
          items.map((tool) => tool.name),
        ),
      searchedNames: (app) =>
        Effect.map(
          sql<{ readonly name: string }>`select s.name from executor_tool_search s
            join apps_host_deployments d on d.id = s.listing
            where d.app = ${app} and d.status = 'active' order by s.name`,
          (rows) => rows.map(({ name }) => name),
        ),
      call: (backend, app, tool) =>
        withItsWork(backend.callTool({ app, tool: ToolName.make(tool), input: {} })),
      mostListedAtOnce: (work) =>
        Effect.suspend(() => {
          Object.assign(listing, { most: 0, statements: 20 });
          return Effect.map(work, () => {
            listing.statements = 0;
            return listing.most;
          });
        }),
      askedDuring: (work) =>
        Effect.suspend(() => {
          asked.length = 0;
          return Effect.map(work, (value) => ({ value, asked: [...asked] }));
        }),
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
