import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { localState, type CompiledStack } from "alchemy";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { provideFreshArtifactStore } from "alchemy/Artifacts";
import type { WorkerProps } from "alchemy/Cloudflare";
import { layerNonInteractive } from "alchemy/Interaction";
import { evalStack } from "alchemy/Stack";
import { ConfigProvider, Effect, Layer } from "effect";
import { transformSync } from "esbuild";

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
const { default: cloudStack } = await import("../alchemy.run.ts");
const { production } = await import("../scripts/worker-builds.ts");

const configuration = {
  ...production.configuration,
  AUTH_EMAIL_PROVISION_SUBDOMAIN: "false",
  EXECUTOR_APPS_SETTINGS_KEY: "0".repeat(64),
};

const workersOf = (stack: CompiledStack) =>
  Object.values(stack.resources)
    .filter((resource) => resource.Type === "Cloudflare.Worker")
    .map((resource) => {
      const { observability, tailConsumers = [] } = resource.Props as WorkerProps;
      return {
        id: resource.LogicalId,
        observability,
        tailConsumers: tailConsumers.map((consumer) =>
          typeof consumer === "string" ? consumer : consumer.LogicalId,
        ),
      };
    });

export const productionWorkers = evalStack(
  cloudStack,
  (stack) => Effect.sync(() => workersOf(stack)),
  { stage: production.stage },
).pipe(
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: configuration }))),
  provideFreshArtifactStore,
  Effect.provide(Layer.mergeAll(layerNonInteractive(), localState())),
  Effect.provide(AlchemyContextLive),
  Effect.provide(NodeServices.layer),
  Effect.ensuring(Effect.sync(() => hooks.deregister())),
);
