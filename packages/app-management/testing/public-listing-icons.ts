import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SqlClient } from "effect/sql";
import {
  makeMemoryRepository,
  makePackageRegistry,
  type PackageRegistry,
} from "@executor-js/app-atproto";
import {
  BuildId,
  BuiltApp,
  CurrentActor,
  OwnerId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type Executor,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { makeRegistryStorage } from "../../app-registry/src/implementation/storage.ts";
import { appRuntime } from "../../sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import {
  atprotoListingMigrationStep,
  atprotoListingMigrationStepName,
} from "../src/implementation/atproto-listing-migration.ts";
import { createDataStepJournal, runDataSteps } from "../src/implementation/data-steps.ts";
import {
  publicListingIconsStep,
  publicListingIconsStepName,
} from "../src/implementation/public-listing-icons.ts";

export const owner = OwnerId.make("organization:acme");
export const namespace = "acme.executor.community";
export const listingName = (label: string) => `@${namespace}/${label}`;

export const declaredIcon = (iconSource: string) =>
  `data:image/svg+xml;base64,${Buffer.from(iconSource).toString("base64")}`;

const iconSource = (files: ReadonlyArray<{ readonly path: string; readonly content: string }>) =>
  files.find((file) => file.path === "icon.ts")?.content;

const standInRuntime = (builds: { count: number }) => ({
  name: "runtime.stand-in",
  loadBuild: () => Effect.die(new Error("The stand-in runtime keeps no builds")),
  build: (input: {
    readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  }) =>
    Effect.gen(function* () {
      builds.count += 1;
      const icon = iconSource(input.files);
      return yield* Schema.decodeUnknownEffect(BuiltApp)({
        build: BuildId.make(`bld_${crypto.randomUUID()}`),
        requirements: {
          accounts: { app: {}, user: {} },
          ...(icon === undefined ? {} : { icons: [{ src: declaredIcon(icon) }] }),
        },
      }).pipe(Effect.orDie);
    }),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The stand-in runtime runs no tools")),
});

export const appFiles = (input: {
  readonly name: string;
  readonly icon: string;
  readonly readme?: string;
  readonly description?: string;
  readonly title?: string;
}): SourceFiles => [
  {
    path: "package.json",
    content: `${JSON.stringify(
      {
        name: input.name,
        ...(input.description === undefined ? {} : { description: input.description }),
        type: "module",
        ...(input.title === undefined ? {} : { executor: { title: input.title } }),
        dependencies: { apps: "0.0.1", effect: "4.1.4" },
      },
      null,
      2,
    )}\n`,
  },
  { path: "index.ts", content: 'export { icons } from "./icon.ts";\n' },
  { path: "icon.ts", content: input.icon },
  ...(input.readme === undefined ? [] : [{ path: "README.md", content: input.readme }]),
];

export interface ListingIconHost {
  readonly executor: Executor;
  readonly packageRegistry: PackageRegistry;
  readonly sql: SqlClient.SqlClient;
  readonly builds: { count: number };
  readonly deployed: (
    name: string,
    files: SourceFiles,
  ) => Effect.Effect<{ readonly app: string; readonly commit: string }, unknown>;
  readonly committed: (
    app: string,
    expected: string,
    files: SourceFiles,
  ) => Effect.Effect<string, unknown>;
  readonly publish: (app: string, commit: string) => Effect.Effect<unknown, unknown>;
  readonly icon: (name: string, commit: string) => Effect.Effect<string, never>;
  readonly forget: Effect.Effect<void, unknown>;
  readonly dataStep: (mode: "report" | "apply") => Effect.Effect<
    {
      readonly outcomes: ReadonlyArray<{ readonly item: string; readonly outcome: string }>;
    },
    unknown
  >;
  readonly migrationStep: (mode: "report" | "apply") => Effect.Effect<
    {
      readonly outcomes: ReadonlyArray<{ readonly item: string; readonly outcome: string }>;
    },
    unknown
  >;
}

export const withListingIconHost = <A, E>(
  use: (host: ListingIconHost) => Effect.Effect<A, E>,
): Effect.Effect<A, unknown> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const registry = yield* makeRegistryStorage({
      owner: (scope) => Effect.succeed(scope === namespace ? owner : null),
      hold: (scope) => Effect.succeed(scope === namespace ? owner : null),
      scopes: (owners) =>
        Effect.succeed(new Map(owners.filter((id) => id === owner).map((id) => [id, namespace]))),
    });
    yield* registry.migrate;
    const builds = { count: 0 };
    const runtime = yield* appRuntime(standInRuntime(builds) as never);
    const executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter(runtime as never),
      registry: { storage: registry },
    } as never);
    const packageRepository = yield* makeMemoryRepository;
    const httpClient = yield* HttpClient.HttpClient;
    const packageRegistry = makePackageRegistry({
      origin: "https://api.executor.test",
      repository: packageRepository,
      secret: Redacted.make("1".repeat(64)),
      egress: { policy: { allowLoopbackHttp: false, allowedHttpOrigins: [] }, client: httpClient },
      handles: {
        authoritative: (handle) => handle.endsWith(".executor.community"),
        owner: (handle) => Effect.succeed(handle === namespace ? owner : null),
        handle: (holder) => Effect.succeed(holder === owner ? namespace : null),
      },
    });
    const host: ListingIconHost = {
      executor,
      packageRegistry,
      sql,
      builds,
      deployed: (name, files) =>
        Effect.gen(function* () {
          const app = yield* executor.apps.create({ owner, name, files } as never);
          const workspace = yield* executor.apps.workspace({ app: app.id, owner } as never);
          const commit = workspace.revision.commit as string;
          yield* executor.apps.deploy({ owner, app: app.id, commit } as never);
          return { app: app.id, commit };
        }),
      committed: (app, expected, files) =>
        executor.apps
          .commit({ app, owner, expected, files, message: "Edit for the listing" } as never)
          .pipe(Effect.map(({ revision }) => revision.commit as string)),
      publish: (app, commit) =>
        executor.publications.publish({ app, owner, namespace, commit } as never),
      icon: (name, commit) =>
        executor.registry.icon({ name, commit } as never).pipe(
          Effect.map((icon) => icon.src),
          Effect.catch((error) => Effect.succeed(`refused: ${error.reason}`)),
        ),
      forget: sql`update executor_public_listings set release = (release::jsonb - 'icon')::json`,
      dataStep: (mode) =>
        Effect.gen(function* () {
          yield* runDataSteps([publicListingIconsStep({ executor }, publicListingIconsStepName)], {
            journal: "private_hosted",
            mode,
            report: "listing-icons",
            exclusive: true,
          });
          const outcomes = (yield* sql`select item, outcome from private_hosted_data_step_items
            where name = ${publicListingIconsStepName}
              and run = ${mode === "apply" ? "apply" : "report:listing-icons"}
            order by item`) as ReadonlyArray<{ readonly item: string; readonly outcome: string }>;
          return { outcomes };
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      migrationStep: (mode) =>
        Effect.gen(function* () {
          yield* runDataSteps(
            [
              atprotoListingMigrationStep(
                { executor, packageRegistry },
                atprotoListingMigrationStepName,
              ),
            ],
            {
              journal: "private_hosted",
              mode,
              report: "atproto-migration",
              exclusive: true,
            },
          );
          const outcomes = (yield* sql`select item, outcome from private_hosted_data_step_items
            where name = ${atprotoListingMigrationStepName}
              and run = ${mode === "apply" ? "apply" : "report:atproto-migration"}
            order by item`) as ReadonlyArray<{ readonly item: string; readonly outcome: string }>;
          return { outcomes };
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    };
    yield* createDataStepJournal("private_hosted");
    return yield* use(host);
  }).pipe(
    Effect.provideService(CurrentActor, "user_listing_icons" as never),
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        pgliteLayer({}),
        FetchHttpClient.layer,
        NodeCrypto.layerSecureRandom,
        NodeCrypto.layerDigest,
      ),
    ),
  );
