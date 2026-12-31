import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  OwnerId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type App,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Deferred, Effect, Fiber, Layer, Option, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import type { AppDescription } from "../../apps-next/src/contract.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { makeControlPlane, type AppsHostPages } from "../src/node/control-plane.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import type { KeptVersion } from "../src/node/version-store.ts";

const owner = OwnerId.make("organization:acme");
const files = [{ path: "index.ts", content: "export const app = undefined;\n" }];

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

export const interruptedDeploy = Effect.gen(function* () {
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
  const app: App = yield* executor.apps.create({ owner, name: "Notes", files } as never);

  const live = yield* Deferred.make<void>();
  const kept: Array<KeptVersion> = [];
  const pages = {
    store: {
      read: () => Effect.succeed(Option.none()),
      retain: () => Effect.andThen(Deferred.succeed(live, undefined), Effect.never),
    },
    versions: {
      record: (_app: string, version: KeptVersion) => Effect.sync(() => void kept.push(version)),
    },
  } as unknown as AppsHostPages;
  let running: string | undefined;
  const host = {
    build: () => Effect.succeed({ ok: true, value: {} }),
    storeBuild: () => Effect.void,
    describe: () => Effect.succeed({ ok: true, value: description }),
    deploy: (_app: string, build: string) =>
      Effect.sync(() => {
        running = build;
        return { ok: true, value: { description, failure: null, migrated: { unknown: [] } } };
      }),
    running: () => Effect.sync(() => (running === undefined ? null : { build: running })),
    records: () => Effect.succeed({ ok: true, value: undefined }),
    deployed: () => Effect.void,
  } as unknown as AppsHost;
  const plane = yield* makeControlPlane({
    host: Effect.succeed(host),
    sql,
    toolSearch: storage.toolSearch,
    appUrl: () => Effect.succeed("https://manual.example"),
    identity: (id) => ({ user: { id }, organization: { id: "organization" } }),
    background: () => Effect.void,
    pages,
  });

  const deploying = yield* Effect.forkChild(
    plane.deploy({ app, files, commit: null } as unknown as Parameters<typeof plane.deploy>[0]),
  );
  yield* Effect.raceFirst(Deferred.await(live), Effect.asVoid(Fiber.join(deploying)));
  yield* Fiber.interrupt(deploying);
  return { active: (yield* plane.active(app.id))?.id, kept };
}).pipe(
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
  ),
);
