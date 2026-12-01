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
import { allowPrivateAppFetch, dataDirectory } from "../contracts/config.ts";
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
  const e2e = (yield* Config.String("EXECUTOR_ENVIRONMENT").pipe(Config.withDefault(""))) === "e2e";
  const shippedVendorForTest = e2e
    ? Option.getOrUndefined(
        yield* Config.String("EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR").pipe(Config.option),
      )
    : undefined;
  const deployPauseForTestMs = e2e
    ? Option.getOrUndefined(
        yield* Config.Int("EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS").pipe(Config.option),
      )
    : undefined;
  const unreachableForTest =
    e2e &&
    (yield* Config.Boolean("EXECUTOR_TEST_APPS_HOST_UNREACHABLE").pipe(Config.withDefault(false)));
  const skipFormatClaimRefusalForTest =
    e2e &&
    (yield* Config.Boolean("EXECUTOR_TEST_APPS_HOST_SKIP_FORMAT_CLAIM").pipe(
      Config.withDefault(false),
    ));
  const platform: SelfHostAppsPlatform = {
    skipFormatClaimRefusalForTest,
    start: nodeAppsHost({
      ...(shippedVendorForTest === undefined ? {} : { shippedVendor: shippedVendorForTest }),
      unreachableForTest,
      ...(deployPauseForTestMs === undefined ? {} : { deployPauseForTestMs }),
      directory,
      npmRegistry: registry,
      fileLimits: defaultFileLimits,
      egress: {
        allowPrivateAppFetch: yield* allowPrivateAppFetch,
        allowedOrigins: (yield* urlPolicyConfig).allowedHttpOrigins,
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
