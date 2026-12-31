import {
  PageBuilder,
  PageStore,
  appsPackage,
  defaultFileLimits,
  localPageStore,
  memoryPublicRateLimit,
  localVersionStore,
  VersionStore,
  nodeAppsHost,
  sandboxedPageBuilder,
} from "@executor-js/apps-host";
import { hostPageBuilder } from "@executor-js/apps-host/development-page-builder";
import { Config, Context, Effect, Layer, Option, Path } from "effect";
import { urlPolicyConfig } from "@executor-js/utils/url-policy";
import {
  allowPrivateAppFetch,
  allowedPrivateAppOrigins,
  dataDirectory,
} from "../contracts/config.ts";
import { selfHostAppsHost, type SelfHostAppsPlatform } from "./apps-host.ts";

export class SelfHostPageBuilds extends Context.Reference<"confined" | "unconfined">(
  "self-host/PageBuilds",
  { defaultValue: () => "confined" },
) {}

const bunPlatform = Effect.gen(function* () {
  const path = yield* Path.Path;
  const directory = `${path.resolve(yield* dataDirectory)}/apps-host`;
  const registry = Option.getOrUndefined(
    yield* Config.String("EXECUTOR_NPM_REGISTRY").pipe(Config.option),
  );
  const pages = yield* Effect.all({
    store: Effect.service(PageStore),
    builder: Effect.service(PageBuilder),
    versions: Effect.service(VersionStore),
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        localPageStore(`${directory}/pages`),
        localVersionStore(`${directory}/versions`),
        ((yield* SelfHostPageBuilds) === "unconfined" ? hostPageBuilder : sandboxedPageBuilder)({
          directory: `${directory}/page-build`,
          registry,
          appsPackage: yield* appsPackage.pipe(Effect.orDie),
        }),
      ),
    ),
  );
  const privateOrigins = yield* allowedPrivateAppOrigins;
  const privateFetch = yield* allowPrivateAppFetch;
  if (!privateFetch && privateOrigins.length === 0) {
    const { allowedHttpOrigins } = yield* urlPolicyConfig;
    if (allowedHttpOrigins.length > 0)
      yield* Effect.logWarning(
        "EXECUTOR_URL_ALLOW_HTTP_ORIGINS covers only Executor's own MCP import and sign-in requests. To let apps reach a private address too, list its origin in EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS.",
      );
  }
  const platform: SelfHostAppsPlatform = {
    start: nodeAppsHost({
      directory,
      npmRegistry: registry,
      fileLimits: defaultFileLimits,
      egress: {
        allowPrivateAppFetch: privateFetch,
        privateOrigins,
      },
    }),
    pages: {
      ...pages,
      rateLimit: memoryPublicRateLimit(),
    },
  };
  return platform;
});

export const selfHostAppsHostOnBun = selfHostAppsHost(bunPlatform);
