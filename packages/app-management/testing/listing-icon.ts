import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  BuildId,
  BuiltApp,
  CurrentActor,
  OwnerId,
  PublicListingIconsHost,
  RegistryError,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type Executor,
  type PublicationListing,
  type RegistryStorage,
  type SourceFile,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { appRuntime } from "../../sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";

export const owner = OwnerId.make("organization:acme");
export const listingName = (label: string) => `@acme.executor.community/${label}`;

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
  readonly version?: string;
  readonly extra?: ReadonlyArray<SourceFile>;
}): SourceFiles => [
  {
    path: "package.json",
    content: `${JSON.stringify(
      {
        name: input.name,
        ...(input.version === undefined ? {} : { version: input.version }),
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
  ...(input.extra ?? []),
];

export const newFormatAppFiles = (input: {
  readonly name: string;
  readonly icon?: string;
  readonly built?: number;
  readonly manifest?: Readonly<Record<string, unknown>>;
  readonly extra?: ReadonlyArray<SourceFile>;
}): SourceFiles => [
  {
    path: "package.json",
    content: `${JSON.stringify(
      {
        name: input.name,
        ...input.manifest,
        type: "module",
        dependencies: { apps: "2.0.0-next.4" },
      },
      null,
      2,
    )}\n`,
  },
  {
    path: "index.ts",
    content: 'import { McpServer } from "apps";\n\nexport default McpServer.make({});\n',
  },
  ...(input.icon === undefined ? [] : [{ path: "ui/icon.svg", content: input.icon }]),
  ...Array.from({ length: input.built ?? 0 }, (_, index) => ({
    path: `ui/dist/assets/chunk-${index}.js`,
    content: `export const chunk = ${index};\n`,
  })),
  ...(input.extra ?? []),
];

const pngHeader = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const screenshot = (path: string, bytes = 64) => ({
  path,
  content: Buffer.from(
    Uint8Array.from({ length: bytes }, (_, index) => pngHeader[index] ?? 0),
  ).toString("base64"),
  encoding: "base64" as const,
});

const emptyCatalog: RegistryStorage = {
  get: () => Effect.fail(new RegistryError({ reason: "not-found" })),
  list: () => Effect.succeed([]),
  owned: () => Effect.succeed([]),
  publish: () => Effect.fail(new RegistryError({ reason: "unsupported" })),
  unpublish: () => Effect.fail(new RegistryError({ reason: "unsupported" })),
};

export interface ListingIconHost {
  readonly executor: Executor;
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
  readonly publishedIcon: (
    app: string,
    commit: string,
    files: SourceFiles,
  ) => Effect.Effect<string, unknown>;
  readonly created: (
    name: string,
    files: SourceFiles,
  ) => Effect.Effect<{ readonly app: string; readonly commit: string }, unknown>;
  readonly readiness: (app: string, files: SourceFiles) => Effect.Effect<string, unknown>;
  readonly listing: (
    app: string,
    commit: string | undefined,
    files: SourceFiles,
  ) => Effect.Effect<PublicationListing | undefined, unknown>;
}

export const withListingIconHost = <A, E>(
  use: (host: ListingIconHost) => Effect.Effect<A, E>,
): Effect.Effect<A, unknown> =>
  Effect.gen(function* () {
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const builds = { count: 0 };
    const runtime = yield* appRuntime(standInRuntime(builds) as never);
    const executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter(runtime as never),
      registry: { storage: emptyCatalog },
    } as never);
    const host: ListingIconHost = {
      executor,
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
      publishedIcon: (app, commit, files) =>
        executor[PublicListingIconsHost]
          .resolveForApp({ owner, app, commit, files } as never)
          .pipe(Effect.map((icon) => icon?.src ?? "none")),
      created: (name, files) =>
        Effect.gen(function* () {
          const app = yield* executor.apps.create({ owner, name, files } as never);
          const workspace = yield* executor.apps.workspace({ app: app.id, owner } as never);
          return { app: app.id, commit: workspace.revision.commit as string };
        }),
      readiness: (app, files) =>
        executor.publications
          .preview({ owner, namespace: "acme.executor.community", app, files } as never)
          .pipe(
            Effect.map((readiness) =>
              readiness.status === "ready" ? "ready" : readiness.issue.reason,
            ),
          ),
      listing: (app, commit, files) =>
        executor.publications
          .preview({
            owner,
            namespace: "acme.executor.community",
            app,
            files,
            ...(commit === undefined ? {} : { commit }),
          } as never)
          .pipe(
            Effect.map((readiness) =>
              readiness.status === "ready" ? readiness.listing : undefined,
            ),
          ),
    };
    return yield* use(host);
  }).pipe(
    Effect.provideService(CurrentActor, "user_listing_icons" as never),
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
