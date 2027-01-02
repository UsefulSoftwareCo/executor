import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Layer } from "effect";
import { Api } from "./infrastructure/api-worker.ts";
import { coloBindings } from "./infrastructure/colo.ts";
import { largeRepliesBinding } from "./infrastructure/large-replies-binding.ts";
import { doLocationHintBinding } from "./infrastructure/location-hint.ts";
import { cloudInvocationDatabase } from "./infrastructure/invocation-database.ts";
import { McpSession, sessionWorkerLimits } from "./infrastructure/mcp.ts";
import { namedOrganizationsLive } from "./infrastructure/named-organizations.ts";
import { postHogBindings } from "./infrastructure/posthog.ts";
import { sentryBindings } from "./infrastructure/sentry.ts";
import {
  cloudObservability,
  cloudTelemetry,
  telemetryBindings,
} from "./infrastructure/telemetry.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { mcpSession } from "./mcp-server.ts";

export class McpServerApps extends Cloudflare.Worker<McpServerApps, {}, McpSession>()(
  "McpServerApps",
) {}

export default McpServerApps.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode("McpServerApps", import.meta.url, workerBuild("mcp-server-apps"))),
      ...(yield* cloudObservability),
      workersDev: false,
      limits: sessionWorkerLimits,
      compatibility: {
        date: "2026-09-08",
        flags: [
          "nodejs_compat",
          "global_fetch_strictly_public",
          "enable_request_signal",
          "no_brotli_content_encoding",
        ],
      },
      env: {
        ...(yield* postHogBindings("McpServerApps")).env,
        AppWorkflows: Cloudflare.Workflow("AppWorkflows", {
          className: "AppWorkflows",
          scriptName: (yield* Api).workerName,
        }),
        ...(yield* telemetryBindings("McpServerApps")),
        ...(yield* sentryBindings("McpServerApps")).env,
        ...(yield* coloBindings),
        ...(yield* doLocationHintBinding),
        ...(yield* largeRepliesBinding),
      },
    };
  }),
  Effect.succeed({}).pipe(
    Effect.provide(
      Layer.mergeAll(McpSession.make(mcpSession), cloudTelemetry).pipe(
        Layer.provide(cloudInvocationDatabase),
        Layer.provide(namedOrganizationsLive),
      ),
    ),
  ),
);
