import { Random } from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Cloudflare from "alchemy/Cloudflare";
import { retain } from "alchemy/RemovalPolicy";
import { Config, Effect, Option } from "effect";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defaultPublicRateLimits } from "@executor-js/apps-host/contracts/limits";
import { publicRateLimitPeriodSeconds } from "./cloud-public-rate-limit.ts";
import {
  copySubrequests,
  defaultCallLimits,
  defaultFileLimits,
  cloudHostLimits,
  defaultHostLimits,
} from "@executor-js/apps-host/contracts/limits";
import { DeploySettingRejected } from "./deploy-settings.ts";
import { productionStage, stageName, testStage } from "./stage.ts";
import { cloudObservability } from "./telemetry.ts";
import { workerBuild } from "./worker-build.ts";

export const onProduction = stageName.pipe(
  Effect.map((name) => Option.getOrUndefined(name) === productionStage),
  Effect.orDie,
);

const atRuntime = <A, E, R>(id: string, definition: Effect.Effect<A, E, R>) =>
  Effect.suspend(() =>
    globalThis.__ALCHEMY_RUNTIME__
      ? (Cloudflare.Worker.ref(id) as unknown as Effect.Effect<A, E, R>)
      : definition,
  );

const platformCompatibility = {
  date: "2026-09-08",
  flags: ["nodejs_compat", "global_fetch_strictly_public", "no_brotli_content_encoding"],
};

const entry = (file: string) => fileURLToPath(new URL(`../${file}`, import.meta.url));

export const AppsPlatformBucket = Cloudflare.R2.Bucket(
  "AppsPlatform",
  testStage.pipe(
    Effect.map((stage) => ({ forceDestroy: Option.isSome(stage) })),
    Effect.orDie,
  ),
).pipe(retain(testStage.pipe(Effect.map(Option.isNone), Effect.orDie)));

export const AppsFilesBucket = Cloudflare.R2.Bucket(
  "AppsFiles",
  testStage.pipe(
    Effect.map((stage) => ({ forceDestroy: Option.isSome(stage) })),
    Effect.orDie,
  ),
).pipe(retain(testStage.pipe(Effect.map(Option.isNone), Effect.orDie)));

export const AppsOutbound = atRuntime(
  "AppsOutbound",
  Cloudflare.Worker("AppsOutbound", {
    workersDev: false,
    compatibility: { date: "2026-09-08", flags: ["global_fetch_strictly_public"] },
    script: "export default { fetch(request) { return fetch(request); } };",
  }),
);

const platformAssets = Effect.runSync(
  Effect.cached(
    Effect.promise(async () => {
      const { mkdir, readFile, readdir, writeFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const pipeline = `${new URL(".", import.meta.url).href}../../../../../packages/apps-host/src/node/vendor-sets.ts`;
      const { publishVendorSets } = (await import(
        pipeline
      )) as typeof import("@executor-js/apps-host/vendor-sets");
      const appsNext = fileURLToPath(new URL("../../../../../packages/apps-next", import.meta.url));
      const directory = fileURLToPath(
        new URL("../../.generated/apps-platform-assets", import.meta.url),
      );
      const files: Record<string, string> = {
        "package.json": await readFile(join(appsNext, "package.json"), "utf8"),
      };
      const walk = async (relative: string): Promise<void> => {
        for (const entry of await readdir(join(appsNext, relative), { withFileTypes: true })) {
          const path = `${relative}/${entry.name}`;
          if (entry.isDirectory()) await walk(path);
          else if (entry.name.endsWith(".ts") || entry.name.endsWith(".css"))
            files[path] = await readFile(join(appsNext, path), "utf8");
        }
      };
      await walk("src");
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "apps-package.json"), JSON.stringify(files));
      await publishVendorSets(directory);
      return directory;
    }),
  ),
);

const npmRegistry = Config.String("EXECUTOR_NPM_REGISTRY").pipe(Config.withDefault(""));

const hostAuth = Effect.gen(function* () {
  return (yield* Random("AppsHostAuth", { bytes: 32 })).text;
});

export const AppsCapabilities = atRuntime(
  "AppsCapabilities",
  Cloudflare.Worker(
    "AppsCapabilities",
    Effect.gen(function* () {
      return {
        main: entry("apps-capabilities.ts"),
        build: workerBuild("apps-capabilities"),
        ...(yield* cloudObservability),
        workersDev: false,
        compatibility: platformCompatibility,
        assets: { directory: yield* platformAssets },
        env: {
          STORE: yield* AppsPlatformBucket,
          FILES: yield* AppsFilesBucket,
          ...(yield* Effect.orDie(vendorAssetsHiddenForTest)),
          ...(yield* Effect.orDie(purgeRefusedForTest)),
        },
      };
    }),
  ),
);

export const AppsBuilder = atRuntime(
  "AppsBuilder",
  Cloudflare.Worker(
    "AppsBuilder",
    Effect.gen(function* () {
      return {
        main: entry("apps-builder.ts"),
        build: workerBuild("apps-builder"),
        ...(yield* cloudObservability),
        workersDev: false,
        compatibility: platformCompatibility,
        assets: { directory: yield* platformAssets },
        env: {
          AUTH: yield* hostAuth,
          NPM_REGISTRY: yield* npmRegistry,
          STORE: yield* AppsPlatformBucket,
        },
      };
    }),
  ),
);

export const vendorAssetsHiddenSetting = "EXECUTOR_APPS_VENDOR_ASSETS_HIDDEN_FOR_TEST";

export const vendorAssetsHiddenForTest = Effect.gen(function* () {
  const hidden = yield* Config.Boolean(vendorAssetsHiddenSetting).pipe(Config.withDefault(false));
  if (!hidden) return {};
  if (Option.isNone(yield* testStage))
    return yield* new DeploySettingRejected({
      message: `${vendorAssetsHiddenSetting} makes the app host read no vendor set from this deploy's assets, as after a later deploy that no longer ships the set an app was built with. It is set only on test stages. Nothing was deployed.`,
    });
  return { VENDOR_ASSETS_HIDDEN_FOR_TEST: "true" };
});

export const purgeRefusedSetting = "EXECUTOR_APPS_PURGE_REFUSED_FOR_TEST";

export const purgeRefusedForTest = Effect.gen(function* () {
  const refused = yield* Config.Boolean(purgeRefusedSetting).pipe(Config.withDefault(false));
  if (!refused) return {};
  if (Option.isNone(yield* testStage))
    return yield* new DeploySettingRejected({
      message: `${purgeRefusedSetting} refuses the second delete batch of each new-format app's first file purge, for a test of the removal's retry. It is set only on test stages. Nothing was deployed.`,
    });
  return { PURGE_REFUSED_FOR_TEST: "true" };
});

export const deployPauseSetting = "EXECUTOR_APPS_DEPLOY_PAUSE_MS";

export const deployPauseForTest = Effect.gen(function* () {
  const pause = yield* Config.Number(deployPauseSetting).pipe(Config.withDefault(0));
  if (pause <= 0) return {};
  if (Option.isNone(yield* testStage))
    return yield* new DeploySettingRejected({
      message: `${deployPauseSetting} holds every redeploy of a new-format app between its migration and its activation, for a test of a deploy under two instances. It is set only on test stages. Nothing was deployed.`,
    });
  return { DEPLOY_PAUSE_FOR_TEST_MS: pause };
});

export const recoveryHoldSetting = "EXECUTOR_APPS_RECOVERY_HOLD_FOR_TEST_MS";

export const recoveryHoldForTest = Effect.gen(function* () {
  const hold = yield* Config.Number(recoveryHoldSetting).pipe(Config.withDefault(0));
  if (hold <= 0) return undefined;
  if (Option.isNone(yield* testStage))
    return yield* new DeploySettingRejected({
      message: `${recoveryHoldSetting} holds every repository-recovery job of the minute cron for a test of the overdue account-event sweep. It is set only on test stages. Nothing was deployed.`,
    });
  return hold;
});

export const recheckAfterSetting = "EXECUTOR_APPS_RECHECK_AFTER_FOR_TEST_MS";

export const recheckAfterForTestSetting = Effect.gen(function* () {
  const after = yield* Config.option(Config.Int(recheckAfterSetting));
  if (Option.isNone(after)) return undefined;
  if (Option.isNone(yield* testStage))
    return yield* new DeploySettingRejected({
      message: `${recheckAfterSetting} shortens how long an account's background re-check waits, for a test of the panel's re-check. It is set only on test stages. Nothing was deployed.`,
    });
  return after.value;
});

export const abortCallSetting = "EXECUTOR_APPS_ABORT_CALL_FOR_TEST";

export const abortCallForTest = Effect.gen(function* () {
  const at = yield* Config.String(abortCallSetting).pipe(Config.withDefault(""));
  if (at === "") return {};
  if (at !== "before-begin" && at !== "after-begin")
    return yield* new DeploySettingRejected({
      message: `${abortCallSetting} is "${at}", but it can only be "before-begin" or "after-begin". Nothing was deployed.`,
    });
  if (Option.isNone(yield* testStage))
    return yield* new DeploySettingRejected({
      message: `${abortCallSetting} aborts one call of every new-format app at ${at}, for a test of the app host's call fence. It is set only on test stages. Nothing was deployed.`,
    });
  return { ABORT_CALL_FOR_TEST: at };
});

export const answersLostSetting = "EXECUTOR_APPS_ANSWERS_LOST_FOR_TEST";

export const answersLostForTest = Effect.gen(function* () {
  const lost = yield* Config.Int(answersLostSetting).pipe(Config.withDefault(0));
  if (lost === 0) return {};
  if (lost < 0)
    return yield* new DeploySettingRejected({
      message: `${answersLostSetting} is ${lost}, but it counts answers to lose and cannot be negative. Nothing was deployed.`,
    });
  if (Option.isNone(yield* testStage))
    return yield* new DeploySettingRejected({
      message: `${answersLostSetting} loses the first answers of every new-format app's tool calls, for a test of the gateway's resend. It is set only on test stages. Nothing was deployed.`,
    });
  return { ANSWERS_LOST_FOR_TEST: lost };
});

export const AppsHost = atRuntime(
  "AppsHost",
  Cloudflare.Worker(
    "AppsHost",
    Effect.gen(function* () {
      return {
        name: `executor-next-hosted-appshost-${yield* Stage}`,
        main: entry("apps-host.ts"),
        build: {
          ...workerBuild("apps-host"),
          input: {
            resolve: {
              alias: {
                [fileURLToPath(
                  new URL("../../../../../packages/apps-host/src/worker/build.ts", import.meta.url),
                )]: entry("apps-host-no-build.ts"),
              },
            },
          },
        },
        ...(yield* cloudObservability),
        workersDev: false,
        compatibility: platformCompatibility,
        env: {
          AUTH: yield* hostAuth,
          APPS: Cloudflare.DurableObject("AppHost"),
          LOADER: Cloudflare.WorkerLoader("LOADER"),
          LOADER_NAMED: true,
          ON_CLOUDFLARE: true,
          CONTROL: Cloudflare.WorkerEntrypoint(yield* AppsCapabilities, "AppsHostControl"),
          PUBLIC_FETCH: yield* AppsOutbound,
          NPM_REGISTRY: yield* npmRegistry,
          APPS_PACKAGE: {},
          WAKE_LIMIT_PER_HOUR: defaultHostLimits.wakesPerHour,
          WAKE_SPACING_MS: defaultHostLimits.wakeSpacingMs,
          MEASURES_USAGE: true,
          FIRST_RESPONSE_MS: cloudHostLimits.firstResponseMs,
          FIRST_RESPONSE_CEILING_MS: cloudHostLimits.firstResponseCeilingMs,
          DATABASE_BYTES_LIMIT: cloudHostLimits.databaseBytes,
          RECORDS_BYTES_LIMIT: defaultHostLimits.recordsBytes,
          IDLE_GAP_MS: cloudHostLimits.idleGapMs,
          IDLE_HOLD_MS: cloudHostLimits.idleHoldMs,
          APP_CPU_MS: defaultCallLimits.cpuMs,
          APP_COPY_SUBREQUESTS: copySubrequests.limits,
          APP_FILE_WRITE_BYTES: defaultFileLimits.writeBytes,
          APP_FILE_APP_BYTES: defaultFileLimits.appBytes,
          ...(yield* Effect.orDie(deployPauseForTest)),
          ...(yield* Effect.orDie(abortCallForTest)),
          ...(yield* Effect.orDie(answersLostForTest)),
        },
      };
    }),
  ).pipe(retain(onProduction)),
);

export { appsFormatPath } from "./apps-platform-paths.ts";

const rateLimitNamespace = (limit: string) =>
  Effect.map(Stage, (stage) =>
    String(
      Number.parseInt(
        createHash("sha256").update(`${stage}:${limit}`).digest("hex").slice(0, 7),
        16,
      ) + 1,
    ),
  );

export const appsControlBindings = Effect.gen(function* () {
  return {
    AUTH: yield* hostAuth,
    APPS_HOST: yield* AppsHost,
    APPS_BUILDER: yield* AppsBuilder,
    STORE: yield* AppsPlatformBucket,
    PUBLIC_REQUESTS: Cloudflare.RateLimit("PUBLIC_REQUESTS", {
      namespaceId: yield* rateLimitNamespace("public-requests"),
      simple: {
        limit: defaultPublicRateLimits.requestsPerMinute,
        period: publicRateLimitPeriodSeconds,
      },
    }),
  };
});
