import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { HostPaths, leanBuildHeader } from "@executor-js/apps-host/contracts/host-api";
import { makeAppsHost } from "@executor-js/apps-host/portable";
import { emptyDatabase } from "@executor-js/lab";
import {
  OwnerId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type AppId,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  newFormatBuildRoute,
  testAppFiles,
} from "../../../../packages/apps-host/testing/new-format-build.ts";
import appsNext from "../../../../packages/apps-next/package.json" with { type: "json" };
import { migrateAppsHost } from "../../../../packages/apps-host/src/node/storage-migrations.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import {
  withCloudAppsHost,
  type CloudAppsHostBindings,
} from "../src/infrastructure/cloud-apps-host.ts";

const workerMegabytes = 128;
const stoppedForMemory = "Worker exceeded memory limit.";

const description = {
  contractVersion: 2,
  appsVersion: appsNext.version,
  effectVersion: "4.1.6",
  mcp: null,
  accounts: [],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
  http: { firstResponseMs: null },
};

export const previewApp = testAppFiles("preview-notes");
export const smallApp = {
  "index.ts": "export const app = undefined;\n",
  "package.json": JSON.stringify({ dependencies: { apps: appsNext.version, effect: "4.1.6" } }),
};

export type Build = "built" | "refused" | "out of memory" | "out of CPU time" | "disconnected";
export type Stopped = "describe" | "deploy";

const builds: Readonly<Record<Build, () => Promise<Response>>> = {
  built: () =>
    Promise.resolve(
      Response.json({ ok: true, value: { mainModule: "app.js", modules: {}, vendor: null } }),
    ),
  refused: () =>
    Promise.resolve(
      Response.json({
        ok: false,
        error: { reason: "BuildFailed", message: "index.ts:1:7: Expected a value" },
      }),
    ),
  "out of memory": () => Promise.reject(new Error(stoppedForMemory)),
  "out of CPU time": () => Promise.reject(new Error("Worker exceeded CPU time limit.")),
  disconnected: () => Promise.reject(new Error("Network connection lost.")),
};

const realBuilder = async () => {
  const route = await newFormatBuildRoute();
  return async (request: Request) => {
    const { answer, megabytes } = await route(request);
    if (megabytes > workerMegabytes) throw new Error(stoppedForMemory);
    return answer;
  };
};

const memoryBucket = () => {
  const objects = new Map<string, { readonly text: string; readonly uploaded: Date }>();
  const body = (key: string) => {
    const kept = objects.get(key);
    return kept === undefined
      ? null
      : {
          key,
          uploaded: kept.uploaded,
          text: () => Promise.resolve(kept.text),
          arrayBuffer: () => new Response(kept.text).arrayBuffer(),
        };
  };
  return {
    get: (key: string) => Promise.resolve(body(key)),
    head: (key: string) => Promise.resolve(body(key)),
    put: async (key: string, value: string | Uint8Array) => {
      objects.set(key, { text: await new Response(value as string).text(), uploaded: new Date(0) });
    },
    delete: (keys: string | ReadonlyArray<string>) => {
      for (const key of [keys].flat()) objects.delete(key);
      return Promise.resolve();
    },
    list: () => Promise.resolve({ objects: [], delimitedPrefixes: [], truncated: false }),
  } as unknown as CloudAppsHostBindings["STORE"];
};

const deploys = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  yield* migrateAppsHost;
  yield* sql`create table organization (id text primary key, slug text not null)`;
  const executor: Executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter({} as never),
  } as never);

  const state = {
    builder: undefined as ((request: Request) => Promise<Response>) | undefined,
    script: [] as ReadonlyArray<Build>,
    stopped: undefined as Stopped | undefined,
    builds: [] as Array<"normal" | "lean">,
    asked: [] as Array<string>,
  };
  const live = new Map<string, string>();
  const ok = (value: unknown) => Response.json({ ok: true, value });
  const appsHost = async (request: Request): Promise<Response> => {
    const route = HostPaths.parse(new URL(request.url).pathname);
    if (route?.kind === "icon") return Response.json({ ok: false, reason: "No icons here" });
    if (route === undefined || !("app" in route)) return ok({ due: 0, later: 0 });
    if (route.kind === "running") {
      const build = live.get(route.app);
      return Response.json(build === undefined ? null : { build });
    }
    if (route.kind === "describe" || route.kind === "deploy") {
      state.asked.push(route.kind);
      if (state.stopped === route.kind) throw new Error(stoppedForMemory);
    }
    if (route.kind === "describe") return ok(description);
    if (route.kind === "deploy") {
      live.set(route.app, ((await request.json()) as { readonly build: string }).build);
      return ok({ description, failure: null, migrated: { unknown: [] } });
    }
    return ok({});
  };
  const bindings: CloudAppsHostBindings = {
    APPS_BUILDER: {
      fetch: (request) => {
        state.builds.push(request.headers.get(leanBuildHeader) === null ? "normal" : "lean");
        return state.builder === undefined
          ? builds[state.script[state.builds.length - 1] ?? "built"]()
          : state.builder(request);
      },
    },
    APPS_HOST: { fetch: appsHost },
    STORE: memoryBucket(),
    AUTH: "secret",
  };
  const { apps } = yield* withCloudAppsHost(
    bindings,
    sql,
    { flatOrigin: () => Effect.succeed("https://app.example") } as never,
    { flat: () => Effect.succeed(true), status: () => Effect.succeed("ready" as const) },
    (() => Effect.die(new Error("No public files here"))) as never,
    undefined,
    (work) => work,
    undefined,
    undefined,
    markdownRefusals,
  )(executor);

  const organization = Effect.gen(function* () {
    const id = crypto.randomUUID();
    yield* sql`insert into organization values (${id}, ${`team-${id.slice(0, 8)}`})`;
    return OwnerId.make(`organization:${id}`);
  });
  const deploy = (
    owner: OwnerId,
    files: Readonly<Record<string, string>>,
    target: { readonly app: AppId } | { readonly name: string } | { readonly copyAs: string },
    given: { readonly script?: ReadonlyArray<Build>; readonly stopped?: Stopped } = {},
  ) =>
    Effect.gen(function* () {
      state.script = given.script ?? [];
      state.stopped = given.stopped;
      state.builds = [];
      state.asked = [];
      const source = Object.entries(files).map(([path, content]) => ({ path, content }));
      const result = yield* (
        "copyAs" in target
          ? Effect.map(
              apps.copy({
                from: {
                  files: source,
                  origin: { reference: "catalog:notes", name: "Notes", commit: null },
                  activation: "deploy",
                },
                owner,
                name: target.copyAs,
              } as never),
              (app) => ({ app }),
            )
          : apps.deploy({ ...target, owner, files: source } as never)
      ).pipe(Effect.result);
      return {
        builds: state.builds,
        asked: state.asked,
        app: result._tag === "Success" ? result.success.app : undefined,
        warnings:
          result._tag === "Success" && "warnings" in result.success
            ? (result.success.warnings as ReadonlyArray<{
                readonly code: string;
                readonly message: string;
              }>)
            : [],
        failure:
          result._tag === "Failure"
            ? (result.failure as unknown as {
                readonly _tag: string;
                readonly message: string;
                readonly reason?: string;
                readonly recovery?: { readonly action: string; readonly instructions: string };
              })
            : undefined,
      };
    });
  return {
    organization,
    deploy,
    withRealBuilder: Effect.promise(async () => {
      state.builder = await realBuilder();
    }),
    liveBuild: (app: AppId) => Effect.sync(() => live.get(app)),
    appNames: (owner: OwnerId) =>
      apps.list({ owner }).pipe(Effect.map((listed) => listed.map(({ name }) => name))),
  };
});

export const cloudDeploys = Effect.gen(function* () {
  const services = yield* Layer.build(
    Layer.mergeAll(emptyDatabase(), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
  );
  return yield* deploys.pipe(Effect.provide(services));
});

export const ownHostBuild = (build: Build) =>
  Effect.gen(function* () {
    const sent: Array<string | null> = [];
    const host = makeAppsHost(
      {
        origin: "http://127.0.0.1",
        secret: "secret",
        send: (request) => {
          sent.push(request.headers.get(leanBuildHeader));
          return builds[build]();
        },
        socket: () => {
          throw new Error("No socket here");
        },
      },
      {} as never,
    );
    const answer = yield* host.build(smallApp, "organization:acme").pipe(Effect.result);
    return { sent, answer };
  });
