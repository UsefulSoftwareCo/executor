import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { emptyDatabase } from "@executor-js/lab";
import { defaultMcpLimits, makeMcp, type McpBackend, type ToolMode } from "@executor-js/mcp";
import {
  AppCodeId,
  AppId,
  AppSkillName,
  AppSlug,
  BuildId,
  CurrentActor,
  OwnerId,
  SourceFilePath,
  VersionId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type App,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Clock, Effect, Layer, Redacted, Schema, type Scope, Stream, Tracer } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import type { AppDescription, CallerIdentity } from "../../apps-next/src/contract.ts";
import { appRuntime } from "../../sdk/src/implementation/app-runtime.ts";
import { database } from "../../sdk/src/implementation/database.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { writeVersionSource } from "../../sdk/src/implementation/version-source.ts";
import { makeControlPlane } from "../src/node/control-plane.ts";
import { AppsHostPlane } from "../src/node/executor.ts";
import { appsHostBackend } from "../src/node/gateway.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import { recordPending, type StoredSkill } from "../src/node/storage.ts";
import { removedRecords } from "./removed-records.ts";

const owner = OwnerId.make("organization:acme");

const noRuntime = {
  name: "runtime.none",
  loadBuild: () => Effect.die(new Error("The apps host builds these apps, not the runtime")),
  build: () => Effect.die(new Error("The apps host builds these apps, not the runtime")),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The apps host runs these apps, not the runtime")),
};

const Greet = Tool.make("greet", {
  description: "Greets the caller",
  parameters: Schema.Struct({ name: Schema.String }),
  success: Schema.String,
}).annotate(Tool.Readonly, true);
const Greeter = Toolkit.make(Greet);

export interface Skill extends StoredSkill {
  readonly files: { readonly "SKILL.md": string } & Readonly<Record<string, string>>;
}

export const skill = (
  name: string,
  description: string,
  files: Readonly<Record<string, string>> = {},
): Skill => ({
  name,
  description,
  files: {
    "SKILL.md": `---\nname: ${name}\ndescription: ${description}\n---\n\nFollow ${name}.\n`,
    ...files,
  },
});

const appServer = (served: ReadonlyArray<Skill>) =>
  Layer.mergeAll(
    McpServer.toolkit(Greeter),
    ...served.map(({ name, files }) => McpServer.skill({ uri: `skill://${name}/SKILL.md`, files })),
  ).pipe(
    Layer.provide(Greeter.toLayer({ greet: ({ name }) => Effect.succeed(`hello ${name}`) })),
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "manual",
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
  mcp: { path: "/mcp", name: "manual", version: "1.0.0", instructions: null },
  accounts: [],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
  http: { firstResponseMs: null },
};

export interface Version {
  readonly id: string;
  readonly packaged: ReadonlyArray<Skill>;
  readonly served: ReadonlyArray<Skill>;
  readonly servesSkills?: boolean | undefined;
  readonly listsTools?: ((caller: string | undefined) => ToolsAnswer) | undefined;
  readonly onRequest?: ((method: string) => void) | undefined;
  readonly onSkillRequest?: ((request: SkillRequest) => Promise<Response>) | undefined;
}

export interface SkillRequest {
  readonly method: "skills/list" | "resources/read";
  readonly uri: string | undefined;
  readonly caller: string | undefined;
  readonly signal: AbortSignal;
  readonly answer: () => Promise<Response>;
}

export type ToolsAnswer =
  | { readonly tools: ReadonlyArray<Readonly<Record<string, unknown>>> }
  | {
      readonly error: { readonly code: number; readonly message: string; readonly data?: unknown };
    };
const answerOf = (answer: ToolsAnswer) =>
  "error" in answer
    ? answer
    : { result: { resultType: "complete", ttlMs: 0, cacheScope: "private", ...answer } };

export interface SkillsApp {
  readonly app: AppId;
  readonly deploy: (version: Version) => Effect.Effect<void, unknown>;
  readonly beginDeploy: (id: string) => Effect.Effect<void, unknown>;
  readonly forget: Effect.Effect<void, unknown>;
  readonly remove: Effect.Effect<void, unknown>;
}

export interface OldFormatApp {
  readonly app: AppId;
  readonly deploy: (version: Pick<Version, "id" | "packaged">) => Effect.Effect<void, unknown>;
}

export interface SkillsHost {
  readonly install: (name: string) => Effect.Effect<SkillsApp, unknown>;
  readonly installOldFormat: (name: string) => Effect.Effect<OldFormatApp, unknown>;
  readonly afterNextRead: (work: Effect.Effect<void, unknown>) => void;
  readonly request: (
    restrict?: (backend: McpBackend<Error>) => McpBackend<Error>,
  ) => McpBackend<Error>;
  readonly mcp: (
    method: string,
    params?: Readonly<Record<string, unknown>>,
    toolMode?: ToolMode,
  ) => Effect.Effect<string, unknown>;
  readonly statements: <A, E>(
    work: Effect.Effect<A, E>,
  ) => Effect.Effect<{ readonly value: A; readonly statements: ReadonlyArray<string> }, E>;
}

export const skillFile = (app: AppId, name: string, file = "SKILL.md") => ({
  app,
  name: AppSkillName.make(name),
  file: SourceFilePath.make(file),
});

export const ways = ["listSkills", "bundleSkills", "readSkill"] as const;

export const askForGuide = (
  backend: McpBackend<Error>,
  way: (typeof ways)[number],
  app: AppId,
): Effect.Effect<{ readonly version: string | null; readonly guide: string | undefined }, Error> =>
  Effect.gen(function* () {
    if (way === "readSkill") {
      const { version, description } = yield* backend.readSkill(skillFile(app, "guide"));
      return { version, guide: description };
    }
    const { version, skills } =
      way === "listSkills"
        ? yield* backend.listSkills({ app })
        : yield* backend.bundleSkills({ app });
    return { version, guide: skills.find((each) => each.name === "guide")?.description };
  });

export const withSkillsHost = <A, E>(
  use: (host: SkillsHost) => Effect.Effect<A, E, Scope.Scope>,
  options: { readonly refreshEveryMs?: number } = {},
): Effect.Effect<A, unknown> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* migrateAppsHost;
    const runtime = yield* appRuntime(noRuntime as never);
    const blobs = memoryBlobStore();
    const executor: Executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs,
      runtime: runtimeAdapter(runtime as never),
    } as never);

    const builds = new Map<
      string,
      (request: Request, caller: string | undefined) => Promise<Response>
    >();
    const live = new Map<string, string>();
    const servers: Array<{ readonly dispose: () => Promise<void> }> = [];
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => Promise.all(servers.map((server) => server.dispose()))),
    );
    const host = {
      fetchFor:
        (app: string, caller: CallerIdentity | undefined, source?: { readonly build?: string }) =>
        (input: RequestInfo | URL, init?: RequestInit) => {
          const running = live.get(app);
          const answer = running === undefined ? undefined : builds.get(source?.build ?? running);
          return answer === undefined
            ? Promise.reject(new Error("The app is not on this host"))
            : answer(new Request(input, init), caller?.user.id);
        },
      records: () => Effect.succeed({ ok: true, value: undefined }),
      running: (app: string) => Effect.succeed({ build: live.get(app), description }),
      deployed: () => Effect.void,
      remove: (app: string) =>
        Effect.andThen(
          Effect.sync(() => live.delete(app)),
          removedRecords(sql, app),
        ),
      pruneBuilds: () => Effect.succeed({ kept: 0, removed: 0, removedBytes: 0 }),
    } as unknown as AppsHost;
    const plane = yield* makeControlPlane({
      host: Effect.succeed(host),
      sql,
      toolSearch: storage.toolSearch,
      appUrl: () => Effect.succeed("https://manual.example"),
      identity: (id) => ({ user: { id }, organization: { id: "organization" } }),
      background: (work) => work,
      ...options,
    });

    let between: Effect.Effect<void, unknown> | undefined;
    const hosted: Executor = {
      ...executor,
      [AppsHostPlane]: {
        ...plane,
        active: (id: string) =>
          Effect.tap(plane.active(id), () =>
            Effect.suspend(() => {
              const work = between ?? Effect.void;
              between = undefined;
              return Effect.orDie(work);
            }),
          ),
      },
    } as Executor;
    const today = {
      listApps: (input) => executor.apps.list(input ?? {}),
      listAccounts: () => Effect.succeed({}),
      listTools: (input, options) => executor.tools.list(input, options),
      searchableTools: (input, options) => executor.tools.searchable(input, options),
      searchTools: (input) => executor.tools.search(input),
      callTool: (input, options) => executor.tools.call(input, options),
      listSkills: (input, options) => executor.skills.list(input, options),
      bundleSkills: (input, options) => executor.skills.bundle(input, options),
      readSkill: (input) => executor.skills.read(input),
      openSkill: (input, choose) => executor.skills.open(input, choose),
      resumeInvocation: () => Effect.die("no call in these tests waits for approval"),
      authorizeElicitation: () => Effect.void,
      findEventSubscription: () => Effect.succeed(null),
      subscribeEvent: () => Effect.die("these tests subscribe to no events"),
      unsubscribeEvent: () => Effect.die("these tests subscribe to no events"),
    } satisfies McpBackend<Error>;
    const request: SkillsHost["request"] = (restrict = (backend) => backend) =>
      appsHostBackend(hosted, today as McpBackend<Error>, {
        restrict,
        caller: Effect.succeed({ user: { id: "member" }, organization: { id: "organization" } }),
      });

    const install = (name: string) =>
      Effect.gen(function* () {
        const created: App = yield* executor.apps.create({
          owner,
          name,
          files: [{ path: "src/index.ts", content: "export default {};\n" }],
        } as never);
        const app = AppId.make(created.id);
        const forget = plane.remove(app);
        const record = (id: string, packaged: ReadonlyArray<Skill>, createdAt: number) =>
          recordPending({
            id,
            app,
            owner,
            build: `bld_${id}`,
            sourceCommit: null,
            skills: packaged,
            createdAt: new Date(createdAt),
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
        return {
          app,
          deploy: ({
            id,
            packaged,
            served,
            servesSkills = true,
            listsTools,
            onRequest,
            onSkillRequest,
          }: Version) =>
            Effect.gen(function* () {
              const build = `bld_${id}`;
              const web = HttpRouter.toWebHandler(appServer(served), { disableLogger: true });
              servers.push(web);
              builds.set(build, async (sent, caller) => {
                const { id, method, params } = (await sent.clone().json()) as {
                  readonly id?: unknown;
                  readonly method?: unknown;
                  readonly params?: { readonly uri?: string };
                };
                onRequest?.(String(method));
                if (method === "tools/list" && listsTools !== undefined)
                  return Response.json({ jsonrpc: "2.0", id, ...answerOf(listsTools(caller)) });
                if (
                  onSkillRequest !== undefined &&
                  (method === "skills/list" || method === "resources/read")
                )
                  return onSkillRequest({
                    method,
                    uri: params?.uri,
                    caller,
                    signal: sent.signal,
                    answer: () => web.handler(sent),
                  });
                return method === "skills/list" && !servesSkills
                  ? new Response("the app is restarting", { status: 503 })
                  : web.handler(sent);
              });
              yield* record(id, packaged, yield* Clock.currentTimeMillis);
              live.set(app, build);
              yield* plane.reconcile(app);
            }),
          beginDeploy: (id: string) =>
            Effect.flatMap(Clock.currentTimeMillis, (now) => record(id, [], now + 1_000)),
          forget,
          remove: Effect.andThen(forget, executor.apps.remove({ app, owner })),
        };
      });

    const installOldFormat: SkillsHost["installOldFormat"] = (name) =>
      Effect.sync(() => {
        const db = database(storage);
        const slug = name.toLowerCase();
        const app = AppId.make(`app_${slug}`);
        let installed = false;
        return {
          app,
          deploy: ({ id, packaged }) =>
            Effect.gen(function* () {
              yield* db.create("deployments", {
                id: VersionId.make(id),
                code: AppCodeId.make(`code_${slug}`),
                owner,
                build: BuildId.make(`bld_${id}`),
                requirements: { accounts: {} },
                createdAt: new Date(0),
                sourceCommit: null,
                fileCount: 1,
              });
              yield* writeVersionSource(blobs, VersionId.make(id), [
                { path: "index.ts", content: "export default {};" },
                ...packaged.flatMap((skill) =>
                  Object.entries(skill.files).map(([path, content]) => ({
                    path: `skills/${skill.name}/${path}`,
                    content,
                  })),
                ),
              ] as never);
              if (installed)
                yield* sql`update executor_apps set active_deployment = ${id} where id = ${app}`;
              else
                yield* db.create("apps", {
                  id: app,
                  code: AppCodeId.make(`code_${slug}`),
                  repository: null,
                  owner,
                  name,
                  activeDeployment: VersionId.make(id),
                  copiedFrom: null,
                  createdAt: new Date(0),
                  slug: AppSlug.make(slug),
                });
              installed = true;
            }),
        };
      });

    return yield* use({
      install,
      installOldFormat,
      afterNextRead: (work) => {
        between = work;
      },
      request,
      mcp: (method, params = {}, toolMode = "legacy") =>
        Effect.gen(function* () {
          const server = yield* makeMcp({
            backend: request(),
            caller: Effect.succeed("member"),
            mode: Effect.succeed("model"),
            toolMode: Effect.succeed(toolMode),
            instructions: "# Executor",
            limits: defaultMcpLimits,
            annotateSkillRead: () => Effect.void,
          });
          let answered = "";
          yield* HttpEffect.toHandled(server.http, (_request, response) =>
            Effect.gen(function* () {
              const web = HttpServerResponse.toWeb(response, {
                context: yield* Effect.context<never>(),
              });
              answered = yield* Effect.promise(() => web.text());
            }),
          ).pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(
                new Request("http://mcp.test/mcp", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    accept: "application/json, text/event-stream",
                    "mcp-protocol-version": "2026-07-28",
                    "mcp-method": method,
                    ...(typeof params["name"] === "string" ? { "mcp-name": params["name"] } : {}),
                  },
                  body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 1,
                    method,
                    params: {
                      ...params,
                      _meta: {
                        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                        "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
                        "io.modelcontextprotocol/clientCapabilities": {},
                      },
                    },
                  }),
                }),
              ),
            ),
          );
          return answered;
        }).pipe(Effect.scoped),
      statements: (work) =>
        Effect.gen(function* () {
          const spans: Array<Tracer.NativeSpan> = [];
          const value = yield* work.pipe(
            Effect.withTracer(
              Tracer.make({
                span: (options) => {
                  const span = new Tracer.NativeSpan(options);
                  spans.push(span);
                  return span;
                },
              }),
            ),
          );
          return {
            value,
            statements: spans.flatMap((span) => {
              const text = span.attributes.get("db.query.text");
              return typeof text === "string" ? [text] : [];
            }),
          };
        }),
    });
  }).pipe(
    Effect.provideService(CurrentActor, "user_member" as never),
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(emptyDatabase(), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
