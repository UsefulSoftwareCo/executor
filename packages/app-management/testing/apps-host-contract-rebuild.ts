import { Effect, Layer, Option, Redacted, Stream } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SqlClient } from "effect/sql";
import {
  AppVersionChanged,
  CurrentActor,
  OwnerId,
  VersionBuildFailed,
  VersionId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type Executor,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { appRuntime } from "../../sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { migrateAppsHost } from "../../apps-host/src/node/storage-migrations.ts";
import {
  readActive,
  recordActivation,
  recordPending,
  type ActiveDeployment,
} from "../../apps-host/src/node/storage.ts";
import type { KeptVersion } from "../../apps-host/src/node/version-store.ts";
import { createDataStepJournal, runDataSteps } from "../src/implementation/data-steps.ts";
import { appsHostContractRebuildScope } from "../src/implementation/apps-host-contract-rebuild.ts";
import { appsHostContractRebuildStep } from "../src/implementation/apps-host-contract-rebuild.ts";
import {
  appsHostContractRebuildStepName,
  type AppsHostContractPlane,
} from "../src/contracts/apps-host-contract-rebuild.ts";

export const owner = OwnerId.make("organization:acme");

const noRuntime = {
  name: "runtime.none",
  loadBuild: () => Effect.die(new Error("The apps host builds these apps, not the runtime")),
  build: () => Effect.die(new Error("The apps host builds these apps, not the runtime")),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The apps host runs these apps, not the runtime")),
};

export const appFiles = (name: string, body: string): SourceFiles => [
  {
    path: "package.json",
    content: `${JSON.stringify(
      {
        name,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.4" },
      },
      null,
      2,
    )}\n`,
  },
  { path: "src/index.ts", content: body },
];

export interface Deployed {
  readonly app: string;
  readonly deployment: string;
}

export interface Active {
  readonly deployment: string;
  readonly contractVersion: unknown;
  readonly files: SourceFiles | undefined;
}

export interface ContractRebuildHost {
  readonly deployed: (input: {
    readonly name: string;
    readonly files: SourceFiles;
    readonly description: Record<string, unknown>;
    readonly keep: boolean;
  }) => Effect.Effect<Deployed, unknown>;
  readonly active: (app: string) => Effect.Effect<Active | undefined, unknown>;
  readonly rebuilds: ReadonlyArray<{
    readonly app: string;
    readonly from: string;
  }>;
  readonly dataStep: (
    mode: "report" | "apply",
    scope: string,
  ) => Effect.Effect<
    {
      readonly outcomes: Readonly<Record<string, string>>;
      readonly run: string;
    },
    unknown
  >;
}

export const withContractRebuildHost = <A, E>(
  use: (host: ContractRebuildHost) => Effect.Effect<A, E>,
  options: { readonly builtContract: number },
): Effect.Effect<A, unknown> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* migrateAppsHost;
    const runtime = yield* appRuntime(noRuntime as never);
    const executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter(runtime as never),
    } as never);
    const kept = new Map<string, KeptVersion>();
    const keptKey = (app: string, version: string) => `${app}/${version}`;
    const rebuilds: Array<{ readonly app: string; readonly from: string }> = [];
    const withSql = <X, Y>(effect: Effect.Effect<X, Y, SqlClient.SqlClient>) =>
      Effect.provideService(effect, SqlClient.SqlClient, sql);
    const activeOne = (app: string) =>
      withSql(readActive([app])).pipe(Effect.map((rows) => rows[0]));

    const activated = (input: {
      readonly app: string;
      readonly files: SourceFiles;
      readonly description: Record<string, unknown>;
      readonly keep: boolean;
    }) =>
      withSql(
        Effect.gen(function* () {
          const id = `dpl_${crypto.randomUUID()}`;
          const createdAt = new Date(Date.now() + rebuilds.length + kept.size);
          yield* recordPending({
            id,
            app: input.app,
            owner,
            build: `bld_${crypto.randomUUID()}`,
            sourceCommit: null,
            skills: [],
            createdAt,
          });
          yield* recordActivation({
            id,
            app: input.app,
            description: input.description,
            mcpPath: null,
            tools: [],
            instructions: null,
            unavailable: null,
            serves: null,
            ttlMs: null,
            listedAt: null,
            needsSetup: null,
          });
          if (input.keep)
            kept.set(keptKey(input.app, id), {
              id,
              owner,
              build: "bld_kept",
              sourceCommit: null,
              createdAt: createdAt.getTime(),
              files: input.files,
            });
          return id;
        }),
      );

    const plane: AppsHostContractPlane = {
      activeAll: withSql(readActive("all")),
      active: activeOne,
      pages: {
        versions: {
          read: (app, version) =>
            Effect.succeed(Option.fromUndefinedOr(kept.get(keptKey(app, version)))),
        },
      },
    };

    const activate: Executor["apps"]["activate"] = (input) =>
      Effect.gen(function* () {
        const version = kept.get(keptKey(input.app, input.version));
        if (version === undefined)
          return yield* new VersionBuildFailed({
            owner,
            name: input.app as never,
            reason: `Executor no longer keeps the source of version ${input.version}.`,
            message: `Executor no longer keeps the source of version ${input.version}.`,
          } as never);
        const current = (yield* activeOne(input.app).pipe(Effect.orDie)) as
          | ActiveDeployment
          | undefined;
        if (input.expectedVersion !== undefined && (current?.id ?? null) !== input.expectedVersion)
          return yield* new AppVersionChanged({
            app: input.app,
            expected: input.expectedVersion,
            current: current === undefined ? null : VersionId.make(current.id),
          });
        rebuilds.push({ app: input.app, from: input.version });
        yield* activated({
          app: input.app,
          files: version.files,
          description: { contractVersion: options.builtContract },
          keep: true,
        }).pipe(Effect.orDie);
        return yield* executor.apps.get({ app: input.app, owner }).pipe(Effect.orDie);
      }) as never;

    const host: ContractRebuildHost = {
      deployed: (input) =>
        Effect.gen(function* () {
          const app = yield* executor.apps.create({
            owner,
            name: input.name,
            files: input.files,
          } as never);
          const deployment = yield* activated({ app: app.id, ...input });
          return { app: app.id, deployment };
        }),
      active: (app) =>
        activeOne(app).pipe(
          Effect.map((row) =>
            row === undefined
              ? undefined
              : {
                  deployment: row.id,
                  contractVersion: (row.description as { readonly contractVersion?: unknown })
                    ?.contractVersion,
                  files: kept.get(keptKey(app, row.id))?.files,
                },
          ),
        ),
      rebuilds,
      dataStep: (mode, scopeText) =>
        withSql(
          Effect.gen(function* () {
            const scope = yield* appsHostContractRebuildScope(scopeText);
            const step = appsHostContractRebuildStep(
              {
                executor: { apps: { activate } },
                appsHostContractRebuild: { plane, scope, passes: 3 },
              },
              appsHostContractRebuildStepName,
            );
            yield* runDataSteps([step], {
              journal: "private_hosted",
              mode,
              report: "contract-rebuild",
              exclusive: true,
            });
            const run = mode === "apply" ? scope.run : "report:contract-rebuild";
            const rows = (yield* sql`select item, outcome from private_hosted_data_step_items
              where name = ${appsHostContractRebuildStepName} and run = ${run}
              order by item`) as ReadonlyArray<{
              readonly item: string;
              readonly outcome: string;
            }>;
            return {
              run,
              outcomes: Object.fromEntries(rows.map((row) => [row.item, row.outcome])),
            };
          }),
        ),
    };
    yield* withSql(createDataStepJournal("private_hosted"));
    return yield* use(host);
  }).pipe(
    Effect.provideService(CurrentActor, "user_contract_rebuild" as never),
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
