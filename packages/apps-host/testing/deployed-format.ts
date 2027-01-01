import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  OwnerId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import type { AppDescription } from "../../apps-next/src/contract.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { withAppsHost, type AppsHostOptions } from "../src/node/executor.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

const owner = OwnerId.make("organization:acme");
const files = [
  { path: "index.ts", content: "export const app = undefined;\n" },
  { path: "package.json", content: JSON.stringify({ dependencies: { apps: "2.0.0-next.4" } }) },
];

const description: AppDescription = {
  contractVersion: 2,
  appsVersion: "2.0.0-next.4",
  effectVersion: "4.1.4",
  mcp: null,
  accounts: [],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
  http: { firstResponseMs: null },
};

const host = Effect.sync(() => {
  const running = new Map<string, string>();
  return {
    build: () => Effect.succeed({ ok: true, value: {} }),
    storeBuild: () => Effect.void,
    describe: () => Effect.succeed({ ok: true, value: description }),
    deploy: (app: string, build: string) =>
      Effect.sync(() => {
        running.set(app, build);
        return { ok: true, value: { description, failure: null, migrated: { unknown: [] } } };
      }),
    running: (app: string) =>
      Effect.sync(() => {
        const build = running.get(app);
        return build === undefined ? null : { build };
      }),
    records: () => Effect.succeed({ ok: true, value: undefined }),
    deployed: () => Effect.void,
    start: () => Effect.succeed({ due: 0, later: 0 }),
    pruneBuilds: () => Effect.succeed({ kept: 0, removed: 0, removedBytes: 0 }),
  } as unknown as AppsHost;
});

export const newFormatDeploys = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  const base: Executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter({} as never),
  } as never);
  const executor = yield* withAppsHost({
    migrate: migrateAppsHost,
    sql,
    toolSearch: storage.toolSearch,
    markdown: markdownRefusals,
    start: () => host,
    appUrl: () => Effect.succeed("https://manual.example"),
  } as unknown as AppsHostOptions)(base);
  const deploy = (input: object) =>
    executor.apps.deploy(input as Parameters<Executor["apps"]["deploy"]>[0]);
  const first = yield* deploy({ owner, name: "Notes", files });
  const again = yield* deploy({ owner, app: first.app.id, files });
  const copied = yield* executor.apps.copy({ owner, name: "Copied notes", from: first.app.id });
  return { deployed: [first.app, again.app], copied };
}).pipe(
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
  ),
);
