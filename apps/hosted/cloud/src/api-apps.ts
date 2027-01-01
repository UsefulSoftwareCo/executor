import { billingBindings } from "./infrastructure/billing-settings.ts";
import * as Cloudflare from "alchemy/Cloudflare";
import { cloudSite } from "./infrastructure/site.ts";
import * as Output from "alchemy/Output";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Config, Effect, Path } from "effect";
import { selfBinding } from "./infrastructure/background-jobs.ts";
import { webhookOverflowBinding } from "./infrastructure/webhook-overflow-binding.ts";
import { quietStreamsBinding } from "./infrastructure/quiet-streams-binding.ts";
import { cloudObservability, telemetryBindings } from "./infrastructure/telemetry.ts";
import { ApiApps } from "./infrastructure/api-worker.ts";
import { workerFirstRoutes } from "./contracts/worker-first-routes.ts";
import { postHogBindings } from "./infrastructure/posthog.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { identityBindings } from "./infrastructure/release.ts";
import { coloBindings } from "./infrastructure/colo.ts";
import { sentryBindings } from "./infrastructure/sentry.ts";
import { authRateLimitSwitchBindings, cloudOrigin } from "./infrastructure/stage.ts";
import { clientMetadataBinding } from "./infrastructure/client-metadata.ts";
import { cloudDevelopment } from "./contracts/development.ts";
import { appCatalogBinding } from "./infrastructure/app-catalog.ts";
import { apiRuntime } from "./main-apps.ts";

export { ApiApps };

export default ApiApps.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    const { dev } = yield* AlchemyContext;
    const path = yield* Path.Path;
    const origin = dev ? undefined : new URL(yield* cloudOrigin.pipe(Effect.orDie));
    const placement = dev
      ? undefined
      : { region: yield* Config.NonEmptyString("CLOUD_PLACEMENT_REGION") };
    const analytics = yield* postHogBindings("ApiApps");
    const sentry = yield* sentryBindings("ApiApps");
    const site = yield* cloudSite;
    return {
      ...(yield* workerCode("ApiApps", import.meta.url, workerBuild("api-apps"))),
      ...(yield* cloudObservability),
      env: {
        ...(yield* telemetryBindings("ApiApps")),
        ...(yield* identityBindings("ApiApps")),
        ...analytics.env,
        CLOUDFLARE_ACCOUNT_ID: yield* Config.String("CLOUDFLARE_ACCOUNT_ID"),
        [selfBinding]: Cloudflare.Workers.Self,
        ...sentry.env,
        ...(yield* billingBindings),
        ...(yield* coloBindings),
        ...(yield* authRateLimitSwitchBindings),
        ...(yield* webhookOverflowBinding),
        ...(yield* quietStreamsBinding),
        ...(origin === undefined ? {} : yield* clientMetadataBinding.pipe(Effect.orDie)),
        ...(origin === undefined ? {} : yield* appCatalogBinding),
      },
      workersDev: false,
      ...(placement === undefined ? {} : { placement }),
      limits: { subrequests: 50_000 },
      compatibility: {
        date: "2026-09-08",
        flags: [
          "nodejs_compat",
          "global_fetch_strictly_public",
          "enable_request_signal",
          "no_brotli_content_encoding",
        ],
      },
      dev: {
        host: "127.0.0.1",
        port: dev ? (yield* cloudDevelopment.pipe(Effect.orDie)).apiPort : 4411,
        strictPort: true,
      },
      assets: {
        directory: dev
          ? site.outdir.pipe(Output.map((directory) => path.resolve(directory)))
          : site.outdir,
        hash: site.hash.output,
        notFoundHandling: "none",
        htmlHandling: "none",
        runWorkerFirst: workerFirstRoutes,
      },
    };
  }),
  apiRuntime,
);
