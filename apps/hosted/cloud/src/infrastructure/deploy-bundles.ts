import type { WorkerProps } from "alchemy/Cloudflare";
import { Config, Effect, FileSystem, Option, Path, Schema } from "effect";
import {
  appsFrameworkDirectory,
  DeployBundleManifest,
  deployBundlesSetting,
  manifestFile,
  migrationsProgram,
  siteDirectory,
  workersDirectory,
} from "../contracts/deploy-bundles.ts";
import { startTag } from "../contracts/release.ts";
import { workerStart } from "./release.ts";

export const appsVersionBinding = "EXECUTOR_APPS_VERSION";

export class DeployBundlesUnusable extends Schema.TaggedError<DeployBundlesUnusable>()(
  "DeployBundlesUnusable",
  { message: Schema.String },
) {}

export const deployBundles = Effect.gen(function* () {
  const configured = yield* Config.String(deployBundlesSetting).pipe(Config.option);
  if (Option.isNone(configured)) return Option.none();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.resolve(configured.value);
  const manifest = yield* fs.readFileString(path.join(directory, manifestFile)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(DeployBundleManifest))),
    Effect.mapError(
      () =>
        new DeployBundlesUnusable({
          message: `${deployBundlesSetting} names ${directory}, which holds no readable ${manifestFile}`,
        }),
    ),
  );
  return Option.some({ directory, manifest });
}).pipe(Effect.orDie);

export const workerCode = (
  id: string,
  main: string,
  build?: NonNullable<WorkerProps["build"]>,
): Effect.Effect<
  | { readonly main: string; readonly build?: NonNullable<WorkerProps["build"]> }
  | { readonly main: string; readonly bundle: false; readonly tags?: Array<string> },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const bundles = yield* deployBundles;
    if (Option.isNone(bundles)) return build === undefined ? { main } : { main, build };
    const worker = bundles.value.manifest.workers[id];
    if (worker === undefined)
      return yield* Effect.die(
        new DeployBundlesUnusable({
          message: `The deploy bundles for tree ${bundles.value.manifest.tree} hold no ${id} Worker. Build them again from this tree.`,
        }),
      );
    const path = yield* Path.Path;
    const start = yield* workerStart(id);
    return {
      main: path.join(bundles.value.directory, workersDirectory, id, worker.main),
      bundle: false as const,
      ...(Option.isSome(start) ? { tags: [startTag(start.value)] } : {}),
    };
  });

export const migrationsCommand = Effect.gen(function* () {
  const bundles = yield* deployBundles;
  if (Option.isNone(bundles)) return { command: "node src/migrate.ts", memo: false as const };
  const path = yield* Path.Path;
  const program = path.relative(
    process.cwd(),
    path.join(bundles.value.directory, migrationsProgram),
  );
  return { command: `node ${program}`, memo: { include: [program] } };
});

export const prebuiltSite = Effect.map(
  deployBundles,
  Option.map(({ directory, manifest }) => ({
    directory: `${directory}/${siteDirectory}`,
    hash: manifest.site.hash,
    settings: manifest.site.settings,
  })),
);

export const appsFrameworkAssets = Effect.gen(function* () {
  const bundles = yield* deployBundles;
  if (Option.isSome(bundles)) {
    const path = yield* Path.Path;
    return Option.some({
      directory: path.join(bundles.value.directory, appsFrameworkDirectory),
      version: bundles.value.manifest.apps.version,
    });
  }
  const directory = yield* Config.String("EXECUTOR_APPS_FRAMEWORK").pipe(Config.option);
  const version = yield* Config.String(appsVersionBinding).pipe(Config.option);
  return Option.isSome(directory) && Option.isSome(version)
    ? Option.some({ directory: directory.value, version: version.value })
    : Option.none();
}).pipe(Effect.orDie);
