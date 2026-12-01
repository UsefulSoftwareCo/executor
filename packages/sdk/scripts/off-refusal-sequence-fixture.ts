import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { SqlClient } from "effect/sql";
import { BuildId } from "../src/contracts/shared.ts";
import { BuiltApp } from "../src/contracts/runtime.ts";
import { refusingNewFormat } from "../src/contracts/apps-platform.ts";
import { CurrentActor, createExecutor, makeExecutorStorage, runtimeAdapter } from "../src/core.ts";
import { appRuntime } from "../src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { markdownRefusals } from "../src/markdown.ts";
import { memoryRegistry, memoryRepositories } from "../src/testing.ts";

const cases = ["files", "commit"] as const;
type Case = (typeof cases)[number];
const name = process.argv[process.argv.indexOf("--case") + 1] as Case;
if (!cases.includes(name)) throw new Error(`--case must be one of ${cases.join(", ")}`);

const transport = {
  name: "runtime.stub",
  loadBuild: () => Effect.die(new Error("The stub runtime keeps no builds")),
  build: () =>
    Effect.gen(function* () {
      const build = yield* Schema.decodeUnknownEffect(BuildId)(`bld_${crypto.randomUUID()}`).pipe(
        Effect.orDie,
      );
      return yield* Schema.decodeUnknownEffect(BuiltApp)({
        build,
        requirements: { accounts: { app: {}, user: {} } },
      }).pipe(Effect.orDie);
    }),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The stub runtime runs no tools")),
};

const manifest = (major: string) => ({
  path: "package.json",
  content: JSON.stringify({ type: "module", dependencies: { apps: major } }),
});
const today = [{ path: "index.ts", content: "export default {}" }, manifest("0.0.1")];
const newFormat = [{ path: "index.ts", content: "export default {}" }, manifest("2.0.0-next.4")];

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  yield* storage.migrate;
  const runtime = yield* appRuntime(transport as never);
  const executor = refusingNewFormat(
    yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter(runtime as never),
      registry: memoryRegistry(),
    } as never),
  );
  const deployed = yield* executor.apps.deploy({
    owner: "local",
    name: "Sequence",
    files: today,
  } as never);
  const app = (deployed as unknown as { readonly app: { readonly id: string } }).app.id;
  const sequence = Effect.map(
    sql<{
      readonly deploy_sequence: number;
    }>`select deploy_sequence from executor_apps where id = ${app}`,
    (rows) => rows[0]?.deploy_sequence ?? null,
  );
  const before = yield* sequence;
  const input =
    name === "files"
      ? { owner: "local", app, files: newFormat }
      : yield* Effect.gen(function* () {
          const workspace = yield* executor.apps.workspace({ app, owner: "local" } as never);
          const saved = yield* executor.apps.commit({
            app,
            owner: "local",
            expected: (workspace as unknown as { revision: { commit: string } }).revision.commit,
            files: newFormat,
            message: "new format",
          } as never);
          return {
            owner: "local",
            app,
            commit: (saved as unknown as { revision: { commit: string } }).revision.commit,
          };
        });
  const refused = yield* executor.apps.deploy(input as never).pipe(
    Effect.match({
      onSuccess: () => ({ outcome: "deployed" as const }),
      onFailure: (error) => ({
        outcome: "refused" as const,
        tag: (error as unknown as { _tag?: string })._tag,
      }),
    }),
  );
  return { case: name, refused, before, after: yield* sequence };
});

const result = await Effect.runPromise(
  Effect.scoped(program.pipe(Effect.provideService(CurrentActor, "local" as never))).pipe(
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
    Effect.timeout("120 seconds"),
  ) as never,
);
console.log(JSON.stringify(result));
