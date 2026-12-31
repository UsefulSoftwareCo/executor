import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  BuildMemoryExceeded,
  OwnerId,
  RuntimeBuildFailed,
  VersionBuildFailed,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type AppId,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Effect, Redacted, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { appRuntime } from "../../sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { withAppsHost } from "../src/node/executor.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

const owner = OwnerId.make("organization:acme");
const olderFormat = [
  { path: "index.ts", content: "export default 1;\n" },
  { path: "package.json", content: JSON.stringify({ dependencies: { apps: "0.0.1-beta" } }) },
];

export type Failure = "compile" | "out of memory";

export const failedDeploys = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  yield* migrateAppsHost;
  const state = { failure: "compile" as Failure };
  const unused = () => Effect.die(new Error("No app runs here"));
  const runtime = yield* appRuntime({
    name: "runtime.none",
    loadBuild: unused,
    build: () =>
      Effect.suspend((): Effect.Effect<never, BuildMemoryExceeded | RuntimeBuildFailed> =>
        state.failure === "out of memory"
          ? Effect.fail(new BuildMemoryExceeded())
          : Effect.fail(
              new RuntimeBuildFailed({
                stage: "compile",
                message: "index.ts:1:7: Expected a value",
              }),
            ),
      ),
    asset: () => Effect.succeed(undefined),
    changes: () => Stream.empty,
    invoke: unused,
  } as never);
  const executor: Executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter(runtime as never),
  } as never);
  const { apps } = yield* withAppsHost({
    startup: "request",
    start: unused,
    sql,
    toolSearch: storage.toolSearch,
    appUrl: () => Effect.succeed("https://notes.example"),
    identity: () => ({ user: null, organization: null }) as never,
    markdown: markdownRefusals,
    background: (work) => work,
  })(executor);

  return {
    keepsClaimedFormats: sql`create function keep_formats() returns trigger language plpgsql as
      ${sql.literal("$$ begin raise exception 'the claim stays'; end $$")}`.pipe(
      Effect.andThen(
        sql`create trigger keep_formats before delete on apps_host_formats
          for each row execute function keep_formats()`,
      ),
    ),
    create: (name: string) =>
      apps.create({ owner, name, files: olderFormat } as never).pipe(Effect.map(({ id }) => id)),
    deploy: (app: AppId, failure: Failure) =>
      Effect.suspend(() => {
        state.failure = failure;
        return apps.deploy({ owner, app, files: olderFormat } as never);
      }).pipe(
        Effect.flip,
        Effect.map((error) => ({
          failed: error._tag,
          message: error.message,
          recovery: Schema.is(VersionBuildFailed)(error) ? error.recovery : undefined,
        })),
      ),
  };
}).pipe(Effect.provide(NodeCrypto.layer));

export const failedDeploysDatabase = pgliteLayer();
