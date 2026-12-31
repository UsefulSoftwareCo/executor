import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { localState, type CompiledStack } from "alchemy";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { provideFreshArtifactStore } from "alchemy/Artifacts";
import type { WorkerProps } from "alchemy/Cloudflare";
import { layerNonInteractive } from "alchemy/Interaction";
import { evalStack } from "alchemy/Stack";
import { ConfigProvider, Effect, FileSystem, Layer, Path } from "effect";
import { transformSync } from "esbuild";
import {
  deployBundlesSetting,
  manifestFile,
  type DeployBundleManifest,
} from "../src/contracts/deploy-bundles.ts";
import { workerStartsSetting } from "../src/contracts/release.ts";

const repository = new URL("../../../../", import.meta.url).href;
const unbuilt = (specifier: string) =>
  specifier.endsWith("/apps-host/src/node/vendor-sets.ts")
    ? "data:text/javascript,export const publishVendorSets = async () => {};"
    : specifier.endsWith(".json") && specifier.includes("/.generated/")
      ? "data:application/json,{}"
      : undefined;

// external: Node strips types but refuses parameter properties. A test run has no generated files, and building the vendor sets takes a minute and 1.6 GB.
const hooks = registerHooks({
  resolve: (specifier, context, next) => {
    const url = unbuilt(specifier);
    return url === undefined ? next(specifier, context) : { url, shortCircuit: true };
  },
  load: (url, context, next) =>
    url.startsWith(repository) && url.endsWith(".ts") && !url.includes("/node_modules/")
      ? {
          format: "module",
          shortCircuit: true,
          source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "ts" }).code,
        }
      : next(url, context),
});
const { cloudStack } = await import("../alchemy.run.ts");
const { production } = await import("../scripts/worker-builds.ts");
const { siteSettings } = await import("../src/infrastructure/site.ts");

const configuration = {
  ...production.configuration,
  AUTH_EMAIL_PROVISION_SUBDOMAIN: "false",
  EXECUTOR_APPS_SETTINGS_KEY: "0".repeat(64),
};

const workerResources = (stack: CompiledStack) =>
  Object.values(stack.resources).filter((resource) => resource.Type === "Cloudflare.Worker");

const workersOf = (stack: CompiledStack) =>
  workerResources(stack).map((resource) => {
    const { observability, tailConsumers = [] } = resource.Props as WorkerProps;
    return {
      id: resource.LogicalId,
      observability,
      tailConsumers: tailConsumers.map((consumer) =>
        typeof consumer === "string" ? consumer : consumer.LogicalId,
      ),
    };
  });

interface NamespaceBinding {
  readonly type: string;
  readonly className?: string;
  readonly scriptName?: unknown;
}

const callersOf = (stack: CompiledStack, className: string) =>
  workerResources(stack)
    .filter(({ LogicalId }) =>
      (stack.bindings[LogicalId] ?? [])
        .flatMap(({ data }): ReadonlyArray<NamespaceBinding> => data.bindings ?? [])
        .some(
          (binding) =>
            binding.type === "durable_object_namespace" &&
            binding.className === className &&
            binding.scriptName !== undefined,
        ),
    )
    .map(({ LogicalId, Props }) => ({
      id: LogicalId,
      placement: (Props as WorkerProps).placement,
    }));

const evaluated = <A>(
  read: (stack: CompiledStack) => A,
  settings: Readonly<Record<string, string>> = {},
) =>
  evalStack(cloudStack(localState()), (stack) => Effect.sync(() => read(stack)), {
    stage: production.stage,
  }).pipe(
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...configuration, ...settings } })),
    ),
    provideFreshArtifactStore,
    Effect.provide(Layer.mergeAll(layerNonInteractive(), localState())),
    Effect.provide(AlchemyContextLive),
    Effect.provide(NodeServices.layer),
    Effect.ensuring(Effect.sync(() => hooks.deregister())),
  );

export const productionWorkers = evaluated(workersOf);

export const databaseRegion = production.configuration.CLOUD_PLACEMENT_REGION;

export const productionCallersOf = (className: string) =>
  evaluated((stack) => callersOf(stack, className));

export const productionFlags = (id: string) =>
  evaluated((stack) =>
    workerResources(stack)
      .filter(({ LogicalId }) => LogicalId === id)
      .flatMap(({ Props }) => (Props as WorkerProps).compatibility?.flags ?? []),
  );

export const productionStartedByHand = (start: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { ids, settings } = yield* evaluated((stack) => ({
      ids: workerResources(stack).map(({ LogicalId }) => LogicalId),
      settings: siteSettings(
        (
          stack.resources.Site?.Props as
            | { readonly env?: Readonly<Record<string, unknown>> }
            | undefined
        )?.env ?? {},
      ),
    }));
    const bundles = yield* fs.makeTempDirectoryScoped({ prefix: "production-bundles-" });
    const digest = "0".repeat(64);
    const manifest: DeployBundleManifest = {
      format: 4,
      tree: "0".repeat(40),
      stage: production.stage,
      site: { hash: digest, settings },
      workers: Object.fromEntries(
        ids.map((id) => [
          id,
          {
            main: "main.js",
            hash: digest,
            bytes: 1,
            compatibility: { date: "2026-09-08", flags: [] },
          },
        ]),
      ),
      apps: { version: "0.0.0", digest },
      builtWith: {},
      builtAt: "2027-01-01T00:00:00.000Z",
      seconds: {},
    };
    yield* fs.writeFileString(path.join(bundles, manifestFile), JSON.stringify(manifest));
    return yield* evaluated(
      (stack) =>
        workerResources(stack).map(({ LogicalId, Props }) => {
          const { main, tags } = Props as WorkerProps;
          return { id: LogicalId, bundled: main?.startsWith(bundles) === true, tags };
        }),
      {
        [deployBundlesSetting]: bundles,
        [workerStartsSetting]: JSON.stringify(Object.fromEntries(ids.map((id) => [id, start]))),
      },
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
