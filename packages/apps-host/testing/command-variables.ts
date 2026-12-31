import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { stdioApp } from "@executor-js/lab";
import type { McpBackend } from "@executor-js/mcp";
import {
  AppId,
  OwnerId,
  ToolName,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { makeControlPlane } from "../src/node/control-plane.ts";
import { AppsHostPlane } from "../src/node/executor.ts";
import { appsHostBackend } from "../src/node/gateway.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import { recordPending } from "../src/node/storage.ts";

const owner = OwnerId.make("organization:local");
const person = { user: { id: "local" }, organization: { id: "local" } };

interface Options {
  readonly server: string;
  readonly parts?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly environment?: string;
  readonly variables?: ReadonlyArray<string>;
  readonly program?: string;
  readonly path?: () => Promise<string | undefined>;
}

const replaced = (source: string, from: string, to: string) => {
  if (!source.includes(from)) throw new Error(`The stdio sample no longer holds ${from}`);
  return source.replace(from, to);
};

const withParts = (options: Options) => (sample: string) => {
  const parts = Object.entries(options.parts ?? { local: [] })
    .map(([prefix, args]) => `part(${JSON.stringify(prefix)}, ${JSON.stringify(args)})`)
    .join(", ");
  const part = replaced(
    sample,
    'export const app = Mcp.proxy({\n  prefix: "local",',
    "const part = (prefix: string, args: Array<string>) => Mcp.proxy({\n  prefix,",
  );
  const command = replaced(
    part,
    '"node", ["/path/to/server.mjs"])',
    `${JSON.stringify(options.program ?? "node")}, ["/path/to/server.mjs", ...args]${options.environment ?? ""})`,
  );
  return replaced(command, "}).pipe(", `});\nexport const app = Layer.mergeAll(${parts}).pipe(`);
};

const served = (options: Options) =>
  Effect.gen(function* () {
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
    const created = yield* executor.apps.create({
      owner,
      name: "Variables",
      files: [{ path: "src/index.ts", content: "export default {};\n" }],
    } as never);
    const app = AppId.make(created.id);
    const { host, build } = yield* stdioApp(options.server, true, {
      app,
      edit: withParts(options),
      ...(options.variables === undefined ? {} : { variables: options.variables }),
      ...(options.path === undefined ? {} : { path: options.path }),
    });
    const plane = yield* makeControlPlane({
      host: Effect.succeed(host),
      sql,
      toolSearch: storage.toolSearch,
      appUrl: () => Effect.succeed("https://variables.example"),
      identity: () => person,
    });
    yield* recordPending({
      id: "dpl_variables",
      app,
      owner,
      build,
      sourceCommit: null,
      skills: [],
      createdAt: new Date(),
    });
    yield* plane.reconcile(app);
    const backend = appsHostBackend(
      { ...executor, [AppsHostPlane]: plane } as Executor,
      {
        listApps: (input) => executor.apps.list(input ?? {}),
        listTools: (input, listing) => executor.tools.list(input, listing),
        callTool: (input, call) => executor.tools.call(input, call),
      } as Partial<McpBackend<Error>> as McpBackend<Error>,
      { restrict: (restricted) => restricted, caller: Effect.succeed(person) },
    );
    return {
      unlisted: Effect.map(plane.active(app), (deployment) => [
        ...(deployment?.unavailable?.map((part) => part.message) ?? []),
        ...(deployment?.needs_setup ? [deployment.needs_setup.message] : []),
      ]),
      call: (tool: string) =>
        backend.callTool({ app, tool: ToolName.make(`local.${tool}`), input: {} }),
    };
  });

export const commandApp = (options: Options) =>
  Effect.gen(function* () {
    // external: the database closes with its scope, and the app is still called after this returns.
    const services = yield* Layer.build(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    );
    return yield* Effect.provideContext(served(options), services);
  });
