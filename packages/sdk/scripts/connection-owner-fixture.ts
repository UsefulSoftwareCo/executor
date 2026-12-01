import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { SqlClient } from "effect/sql";
import { BuildId } from "../src/contracts/shared.ts";
import { BuiltApp } from "../src/contracts/runtime.ts";
import { CurrentActor, createExecutor, makeExecutorStorage, runtimeAdapter } from "../src/core.ts";
import { appRuntime } from "../src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { markdownRefusals } from "../src/markdown.ts";
import { memoryRegistry, memoryRepositories } from "../src/testing.ts";

const appOwner = "owner_y";
const caller = "owner_x";
const declaredHost = "api.owner-fixture.example";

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
        requirements: {
          accounts: {
            app: {},
            user: {
              key: {
                definition: {
                  name: "Owner fixture service",
                  auth: {
                    key: {
                      type: "secrets",
                      label: "API key",
                      fields: {
                        type: "object",
                        properties: { key: { type: "string" } },
                        required: ["key"],
                      },
                    },
                  },
                  hosts: [declaredHost],
                },
                cardinality: "one",
              },
            },
          },
        },
      }).pipe(Effect.orDie);
    }),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The stub runtime runs no tools")),
};

const outcome = <A>(effect: Effect.Effect<A, unknown>) =>
  effect.pipe(
    Effect.match({
      onSuccess: (value) => ({ ok: true as const, value }),
      onFailure: (error) => ({
        ok: false as const,
        tag: String((error as { readonly _tag?: unknown })._tag),
      }),
    }),
  );

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  yield* storage.migrate;
  const runtime = yield* appRuntime(transport as never);
  const executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter(runtime as never),
    registry: memoryRegistry(),
  } as never);
  const deployed = (yield* executor.apps.deploy({
    owner: appOwner,
    name: "Owner fixture",
    files: [
      { path: "index.ts", content: "export default {}" },
      {
        path: "package.json",
        content: JSON.stringify({ type: "module", dependencies: { apps: "0.0.1" } }),
      },
    ],
  } as never)) as unknown as {
    readonly app: {
      readonly id: string;
      readonly name: string;
      readonly requirements: {
        readonly accounts: Readonly<Record<string, { readonly provider: string }>>;
      };
    };
  };
  const app = deployed.app;
  const provider = app.requirements.accounts.key?.provider ?? "";

  const created = yield* outcome(
    executor.accountConnections.create({
      owner: caller,
      target: { app: app.id, requirement: "key" },
    } as never),
  );
  const create = {
    outcome: created.ok ? "created" : created.tag,
    connectionOwner: created.ok ? (created.value as { readonly owner: string }).owner : null,
  };

  let connection: string;
  if (created.ok) connection = (created.value as { readonly id: string }).id;
  else {
    connection = `con_${crypto.randomUUID()}`;
    const target = JSON.stringify({
      app: app.id,
      requirement: "key",
      scope: "user",
      name: app.name,
      owner: appOwner,
    });
    const now = Date.now();
    yield* sql`insert into executor_account_connections
      (id, owner, provider, reconnect_account, state, revision, oauth_attempt, created_at, expires_at, target)
      values (${connection}, ${caller}, ${provider}, null, ${JSON.stringify({ status: "pending" })}::json,
        ${connection}, null, ${new Date(now)}, ${new Date(now + 30 * 60_000)}, ${target}::json)`;
  }
  const submitted = yield* outcome(
    executor.accountConnections.submit({
      connection,
      owner: caller,
      method: "key",
      fields: Redacted.make({ key: "owner-fixture-value" }),
    } as never),
  );
  const accounts = (yield* sql`select owner, allowed_hosts from executor_accounts
    where owner = ${caller}`) as ReadonlyArray<{
    readonly owner: string;
    readonly allowed_hosts: unknown;
  }>;
  const [stored] = (yield* sql`select state from executor_account_connections
    where id = ${connection}`) as ReadonlyArray<{ readonly state: unknown }>;
  const state = typeof stored?.state === "string" ? JSON.parse(stored.state) : stored?.state;
  const complete = {
    outcome: submitted.ok ? "completed" : submitted.tag,
    callerAccounts: accounts.length,
    callerAccountsWithAppHosts: accounts.filter((row) =>
      JSON.stringify(row.allowed_hosts ?? null).includes(declaredHost),
    ).length,
    connectionState: (state as { readonly status?: string } | undefined)?.status ?? null,
  };
  return { create, complete };
}).pipe(Effect.provideService(CurrentActor, caller as never));

Effect.runPromise(
  Effect.scoped(program).pipe(
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
    Effect.timeout("120 seconds"),
  ) as never,
).then(
  (result) => {
    const { create, complete } = result as {
      readonly create: { readonly outcome: string };
      readonly complete: {
        readonly outcome: string;
        readonly callerAccounts: number;
        readonly callerAccountsWithAppHosts: number;
        readonly connectionState: string | null;
      };
    };
    const createRefused = create.outcome === "AppNotFound";
    const completeRefused =
      complete.outcome === "AccountConnectionRefused" &&
      complete.callerAccounts === 0 &&
      complete.connectionState === "pending";
    console.log(`create: ${createRefused ? "pass" : "FAIL"} ${JSON.stringify(create)}`);
    console.log(`complete: ${completeRefused ? "pass" : "FAIL"} ${JSON.stringify(complete)}`);
    console.log(JSON.stringify(result));
    process.exit(createRefused && completeRefused ? 0 : 1);
  },
  (error) => {
    console.error(String(error).slice(0, 2000));
    process.exit(2);
  },
);
