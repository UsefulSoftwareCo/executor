import { createHash } from "node:crypto";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as State from "alchemy/State";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { provideFreshArtifactStore } from "alchemy/Artifacts";
import { layerNonInteractive } from "alchemy/Interaction";
import { evalStack } from "alchemy/Stack";
import { Clock, ConfigProvider, Effect, FileSystem, Layer, Path, Redacted, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { packAppsFramework } from "@executor-js/hosted-cloud/apps-framework";
import {
  appsFrameworkDirectory,
  DeployBundleManifest,
  generatedDirectory,
  manifestFile,
  migrationsProgram,
  siteDirectory,
  workerBundleSettingsFrom,
  workersBundlingTheSite,
  workersDirectory,
  type PrebuiltWorker,
} from "@executor-js/hosted-cloud/deploy-bundles";
import { DeployFailed, type BuildRequest } from "../contracts/deploy.ts";
import { stackOutput } from "./alchemy.ts";
import { output, run } from "./run.ts";

interface WorkerProps {
  readonly main?: string;
  readonly script?: string;
  readonly isExternal?: boolean;
  readonly exports?: Record<string, unknown>;
  readonly build?: unknown;
}

interface BundledFile {
  readonly path: string;
  readonly content: string | Uint8Array;
}

const alchemyEntry = import.meta.resolve("alchemy");
const alchemyModule = (name: string) =>
  import(
    new URL(`${name}${alchemyEntry.endsWith(".ts") ? ".ts" : ".js"}`, new URL("./", alchemyEntry))
      .href
  );
const {
  WorkerBundle,
}: {
  readonly WorkerBundle: Effect.Effect<
    {
      readonly build: (
        options: object,
      ) => Effect.Effect<{ readonly files: ReadonlyArray<BundledFile> }, Error>;
    },
    never,
    FileSystem.FileSystem | Path.Path
  >;
} = await alchemyModule("Cloudflare/Workers/Sources/Rolldown");
const {
  getCompatibility,
}: {
  readonly getCompatibility: (props: WorkerProps) => { date: string; flags: Array<string> };
} = await alchemyModule("Cloudflare/Workers/Compatibility");

const compatibilityOf = (props: WorkerProps) => {
  const { date, flags } = getCompatibility(props);
  return { date, flags };
};

export const repositoryRoot = new URL("../../../", import.meta.url);
const cloudRelative = "apps/hosted/cloud";

export const appsPlatformLoader = (root: string) =>
  `${root}/${cloudRelative}/scripts/apps-platform-loader.mjs`;

const registerAppsPlatformHooks = (root: string) =>
  register(
    pathToFileURL(`${root}/packages/apps-host/scripts/esbuild-in-node-hooks.mjs`).href,
    import.meta.url,
  );

const standInConfiguration: Readonly<Record<string, string>> = {
  NODE_ENV: "production",
  CLOUDFLARE_ACCOUNT_ID: "00000000000000000000000000000000",
  CLOUDFLARE_API_TOKEN: "unused",
  BETTER_AUTH_SECRET: "0".repeat(64),
  EXECUTOR_ENCRYPTION_KEY: "0".repeat(64),
  EXECUTOR_APPS_SETTINGS_KEY: "0".repeat(64),
  CLOUD_PLACEMENT_REGION: "aws:us-east-1",
  AUTUMN_SECRET_KEY: "am_sk_live_unused",
  AUTUMN_SERVER_URL: "https://api.useautumn.com",
  AXIOM_TOKEN: "unused",
  AXIOM_ORG_ID: "unused",
  PLANETSCALE_ORGANIZATION: "unused",
  PLANETSCALE_DATABASE_NAME: "unused",
  PLANETSCALE_CLUSTER_SIZE: "unused",
  PLANETSCALE_REGION: "unused",
  PLANETSCALE_API_TOKEN: "unused",
  PLANETSCALE_API_TOKEN_ID: "unused",
  GITHUB_CLIENT_ID: "unused",
  GITHUB_CLIENT_SECRET: "unused",
  GOOGLE_CLIENT_ID: "unused",
  GOOGLE_CLIENT_SECRET: "unused",
  OAUTH_PROXY_SECRET: "0".repeat(32),
  OAUTH_PROXY_PRODUCTION_URL: "https://executor.sh",
  CONTEXT_DEV_API_KEY: "unused",
  AUTH_EMAIL_DOMAIN: "executor.sh",
  TEST_STAGE_DATABASE_PROVIDER: "planetscale",
  TEST_STAGE_RETENTION: "retained",
  TEST_STAGE_BACKGROUND: "active",
  TEST_STAGE_TELEMETRY: "off",
  TEST_STAGE_EXPIRES_AT: "",
  TEST_STAGE_DATABASE: "unused",
  TEST_STAGE_DATABASE_ADMIN_URL: "postgres://unused@localhost/unused",
  TEST_STAGE_NEON_PROJECT_ID: "unused",
  NEON_API_KEY: "unused",
  EXECUTOR_BUILD_VERSION: "0".repeat(40),
};

export const BuildSettings = Schema.Struct({
  config: Schema.Record(Schema.String, Schema.String),
  site: Schema.Record(Schema.String, Schema.String),
});
export type BuildSettings = typeof BuildSettings.Type;

const sha256 = (content: string | Uint8Array) => createHash("sha256").update(content).digest("hex");

const digestOf = (entries: ReadonlyArray<readonly [string, string]>) =>
  sha256(
    entries
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([name, digest]) => `${name}\0${digest}`)
      .join("\n"),
  );

export const hashDirectory = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries: Array<readonly [string, string]> = [];
    for (const entry of yield* fs.readDirectory(directory, { recursive: true })) {
      const file = path.join(directory, entry);
      if ((yield* fs.stat(file)).type !== "File") continue;
      entries.push([entry.split(path.sep).join("/"), sha256(yield* fs.readFile(file))]);
    }
    return digestOf(entries);
  });

const stringifiedSetting = (value: unknown) => {
  if (typeof value === "string") return value;
  if (Redacted.isRedacted(value)) return String(Redacted.value(value));
  return value === undefined ? undefined : String(value);
};

const resolvedSetting = (name: string, value: unknown, given: BuildSettings["site"]) => {
  const provided = given[name];
  if (provided !== undefined) return provided;
  if (Output.isOutput(value)) return undefined;
  return stringifiedSetting(value);
};

const makeCloudflareOutputsState = (cache: Map<string, unknown>) =>
  Layer.effect(
    State.State,
    Effect.gen(function* () {
      const base = yield* yield* State.State;
      const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner | Path.Path>();
      return Effect.succeed<State.StateService>({
        ...base,
        getOutput: ({ stack, stage }) => {
          const key = `${stack}/${stage}`;
          if (cache.has(key)) return Effect.succeed(cache.get(key));
          return stackOutput(stack, stage).pipe(
            Effect.provide(services),
            Effect.tap((value) => Effect.sync(() => cache.set(key, value))),
            Effect.mapError((error) => new State.StateStoreError({ message: error.message })),
          );
        },
      });
    }),
  ).pipe(Layer.provide(Alchemy.localState()));

const timedSeconds = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis;
    const value = yield* effect;
    return [value, Math.round((yield* Clock.currentTimeMillis) - start) / 1000] as const;
  });

export const currentTree = output("git", ["rev-parse", "HEAD^{tree}"]);

export const ensureCleanTree = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(repositoryRoot);
  const status = yield* output("git", ["status", "--porcelain", "--untracked-files=no"], {
    cwd: root,
  });
  if (status !== "")
    return yield* new DeployFailed({
      phase: "bundles",
      message: "The working tree has uncommitted changes; bundles are keyed by the committed tree.",
    });
});

export const buildBundles = (
  request: BuildRequest,
  settings: BuildSettings,
  options: { readonly liveState?: boolean } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* path.fromFileUrl(repositoryRoot);
    const cloud = path.join(root, cloudRelative);
    const out = path.resolve(request.out);
    yield* ensureCleanTree;
    const tree = yield* currentTree;
    const started = yield* Clock.currentTimeMillis;
    yield* fs.remove(out, { recursive: true, force: true });
    yield* fs.makeDirectory(path.join(out, workersDirectory), { recursive: true });

    const [, frameworkSeconds] = yield* timedSeconds(
      Effect.all(
        [
          run("bundles", "bun", ["run", "framework:build", "--fresh"], { cwd: cloud }),
          run("bundles", "bun", ["run", "apps:build", "--fresh"], { cwd: root }),
        ],
        { concurrency: "unbounded" },
      ),
    );

    const ambientEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    const configuration = {
      ...standInConfiguration,
      ...(options.liveState === true ? ambientEnv : workerBundleSettingsFrom(process.env)),
      ...settings.config,
    };
    const builtWith = workerBundleSettingsFrom(configuration);
    if (builtWith.EXECUTOR_APPS_PLATFORM === "true") registerAppsPlatformHooks(root);
    const { deployableStack } = yield* Effect.promise(
      () => import("@executor-js/hosted-cloud/deployable"),
    );
    const [built, bundleSeconds] = yield* timedSeconds(
      evalStack(
        deployableStack,
        (stack) =>
          Effect.gen(function* () {
            const site = Object.values(stack.resources).find(
              (resource) => resource.Type === "Command.Build" && resource.LogicalId === "Site",
            );
            if (site === undefined)
              return yield* new DeployFailed({
                phase: "bundles",
                message: "The stack declares no Site build",
              });
            const siteEnv: Record<string, string> = {};
            const unresolved: Array<string> = [];
            const siteProps = site.Props as { readonly env?: Readonly<Record<string, unknown>> };
            const liveOutputsState =
              options.liveState === true ? makeCloudflareOutputsState(new Map()) : undefined;
            for (const [name, value] of Object.entries(siteProps.env ?? {})) {
              const resolved =
                settings.site[name] !== undefined
                  ? settings.site[name]
                  : Output.isOutput(value) && liveOutputsState !== undefined
                    ? stringifiedSetting(
                        yield* Output.evaluate(value, {}).pipe(
                          Effect.provide(liveOutputsState),
                          Effect.mapError(
                            (error) =>
                              new DeployFailed({
                                phase: "bundles",
                                message: `Resolving site setting ${name} failed: ${String(error)}`,
                              }),
                          ),
                        ),
                      )
                    : resolvedSetting(name, value, settings.site);
              if (resolved === undefined) unresolved.push(name);
              else siteEnv[name] = resolved;
            }
            if (unresolved.length > 0)
              return yield* new DeployFailed({
                phase: "bundles",
                message: `The site settings ${unresolved.join(", ")} come from other stacks; pass them in the build settings for ${request.stage}.`,
              });
            const workers = Object.values(stack.resources).flatMap((resource) => {
              const props = resource.Props as WorkerProps | undefined;
              return resource.Type === "Cloudflare.Worker" &&
                props?.main !== undefined &&
                props.script === undefined
                ? [{ id: resource.LogicalId, props }]
                : [];
            });
            const bundler = yield* WorkerBundle;
            const bundle = (worker: (typeof workers)[number]) =>
              bundler
                .build({
                  id: worker.id,
                  main: worker.props.main,
                  compatibility: compatibilityOf(worker.props),
                  entry: worker.props.isExternal
                    ? { kind: "external" }
                    : { kind: "effect", exports: worker.props.exports ?? {} },
                  stack: { name: stack.name, stage: stack.stage },
                  extraOptions: worker.props.build,
                })
                .pipe(
                  Effect.mapError(
                    (error) =>
                      new DeployFailed({
                        phase: "bundles",
                        message: `Bundling ${worker.id} failed: ${error.message}`,
                      }),
                  ),
                  Effect.flatMap((result) =>
                    Effect.gen(function* () {
                      const directory = path.join(out, workersDirectory, worker.id);
                      for (const file of result.files) {
                        const target = path.join(directory, file.path);
                        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
                        yield* typeof file.content === "string"
                          ? fs.writeFileString(target, file.content)
                          : fs.writeFile(target, file.content);
                      }
                      const main = result.files[0]?.path;
                      if (main === undefined)
                        return yield* new DeployFailed({
                          phase: "bundles",
                          message: `Bundling ${worker.id} produced no files`,
                        });
                      const uploaded = result.files.filter((file) => !file.path.endsWith(".map"));
                      return [
                        worker.id,
                        {
                          main,
                          hash: digestOf(
                            uploaded.map((file) => [file.path, sha256(file.content)] as const),
                          ),
                          compatibility: compatibilityOf(worker.props),
                          bytes: uploaded.reduce(
                            (total, file) =>
                              total +
                              (typeof file.content === "string"
                                ? Buffer.byteLength(file.content)
                                : file.content.byteLength),
                            0,
                          ),
                        } satisfies PrebuiltWorker,
                      ] as const;
                    }),
                  ),
                );
            const siteBuild = timedSeconds(
              run("bundles", "bun", ["run", "hosted:cloud:site:build"], {
                cwd: root,
                env: siteEnv,
                removeEnv: ["EXECUTOR_BUILD_VERSION", "SENTRY_AUTH_TOKEN", "SENTRY_RELEASE"],
              }),
            );
            const [[, siteSeconds], early] = yield* Effect.all(
              [
                siteBuild,
                Effect.forEach(
                  workers.filter((worker) => !workersBundlingTheSite.has(worker.id)),
                  bundle,
                  { concurrency: 2 },
                ),
              ],
              { concurrency: "unbounded" },
            );
            const late = yield* Effect.forEach(
              workers.filter((worker) => workersBundlingTheSite.has(worker.id)),
              bundle,
            );
            return {
              siteEnv,
              siteSeconds,
              workers: Object.fromEntries([...early, ...late]),
            };
          }),
        { stage: request.stage },
      ).pipe(
        Effect.provide(
          ConfigProvider.layerAdd(
            ConfigProvider.fromEnv({ env: { ...configuration, ALCHEMY_STAGE: request.stage } }),
            { asPrimary: true },
          ),
        ),
        provideFreshArtifactStore,
        Effect.provide(Layer.mergeAll(layerNonInteractive(), Alchemy.localState())),
        Effect.provide(AlchemyContextLive),
      ),
    );

    yield* run(
      "bundles",
      path.join(cloud, "node_modules/.bin/esbuild"),
      [
        "src/migrate.ts",
        "--bundle",
        "--platform=node",
        "--format=esm",
        "--target=node22",
        "--log-level=error",
        `--outfile=${path.join(out, migrationsProgram)}`,
        "--banner:js=import { createRequire as __executorRequire } from 'node:module'; const require = __executorRequire(import.meta.url);",
      ],
      { cwd: cloud },
    );
    const apps = yield* packAppsFramework(root, path.join(out, appsFrameworkDirectory));
    const generated = path.join(cloud, ".generated");
    yield* fs.copy(path.join(generated, "site"), path.join(out, siteDirectory));
    yield* fs.makeDirectory(path.join(out, generatedDirectory), { recursive: true });
    for (const file of [
      "executor-authoring.json",
      "executor-authoring-apps.json",
      "executor-api-revision.json",
      "executor-api-revision-apps.json",
    ])
      yield* fs.copyFile(path.join(generated, file), path.join(out, generatedDirectory, file));
    const manifest: DeployBundleManifest = {
      format: 4,
      tree,
      stage: request.stage,
      site: { hash: yield* hashDirectory(path.join(out, siteDirectory)), settings: built.siteEnv },
      workers: built.workers,
      apps,
      builtWith,
      builtAt: new Date(started).toISOString(),
      seconds: {
        framework: frameworkSeconds,
        site: built.siteSeconds,
        bundles: bundleSeconds,
        total: Math.round((yield* Clock.currentTimeMillis) - started) / 1000,
      },
    };
    yield* fs.writeFileString(
      path.join(out, manifestFile),
      yield* Schema.encodeEffect(Schema.fromJsonString(DeployBundleManifest))(manifest),
    );
    return manifest;
  });

export const readManifest = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs
      .readFileString(path.join(directory, manifestFile))
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(DeployBundleManifest))),
      );
  });

export const restoreGenerated = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = path.join(yield* path.fromFileUrl(repositoryRoot), cloudRelative, ".generated");
    yield* fs.makeDirectory(target, { recursive: true });
    for (const file of yield* fs.readDirectory(path.join(directory, generatedDirectory)))
      yield* fs.copyFile(path.join(directory, generatedDirectory, file), path.join(target, file));
  });
