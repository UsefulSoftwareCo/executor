import { sessionListingRoom } from "@executor-js/sdk/core";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Layer, Schema } from "effect";
import { Api } from "./infrastructure/api-worker.ts";
import { appDataSupervisors } from "./infrastructure/app-data.ts";
import { cloudInvocationDatabase } from "./infrastructure/invocation-database.ts";
import { ListingRoomSetting } from "./infrastructure/listing-room.ts";
import { McpSession, SessionNamespace, sessionWorkerLimits } from "./infrastructure/mcp.ts";
import { cloudMcpIdentity } from "./infrastructure/mcp-auth.ts";
import { McpServer } from "./infrastructure/mcp-server-worker.ts";
import { namedOrganizationsLive } from "./infrastructure/named-organizations.ts";
import { sessionPlacement } from "./infrastructure/organization-route.ts";
import { makeMcpSession } from "./infrastructure/mcp-session.ts";
import { mcpSessionKeys } from "./infrastructure/mcp-session-keys.ts";
import { postHogBindings } from "./infrastructure/posthog.ts";
import { sentryBindings } from "./infrastructure/sentry.ts";
import { cloudServingProduct } from "./infrastructure/serving-product.ts";
import {
  cloudTelemetry,
  sampledCloudObservability,
  telemetryBindings,
} from "./infrastructure/telemetry.ts";
import { frontsBuildAppsPlatform } from "./infrastructure/apps-platform-setting.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { coloBindings } from "./infrastructure/colo.ts";
import { largeRepliesBinding } from "./infrastructure/large-replies-binding.ts";
import { doLocationHintBinding } from "./infrastructure/location-hint.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";

export const mcpSession = Effect.gen(function* () {
  const executor = yield* cloudServingProduct(yield* appDataSupervisors).pipe(
    Effect.provideService(ListingRoomSetting, sessionListingRoom),
  );
  const environment = yield* Cloudflare.WorkerEnvironment;
  const idFromName = Schema.decodeUnknownEffect(SessionNamespace)(environment.McpSession).pipe(
    Effect.map((namespace) => (name: string) => namespace.idFromName(name)),
    Effect.orDie,
  );
  return yield* makeMcpSession({
    executor,
    identity: yield* cloudMcpIdentity,
    keys: yield* mcpSessionKeys,
    idFromName,
    placement: yield* sessionPlacement,
  });
}).pipe(Effect.orDie);

export default McpServer.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode(
        "McpServer",
        import.meta.url,
        workerBuild("mcp-server", {
          appsPlatform: yield* frontsBuildAppsPlatform.pipe(Effect.orDie),
        }),
      )),
      ...(yield* sampledCloudObservability),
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
        ...(yield* postHogBindings("McpServer")).env,
        AppWorkflows: Cloudflare.Workflow("AppWorkflows", {
          className: "AppWorkflows",
          scriptName: (yield* Api).workerName,
        }),
        ...(yield* telemetryBindings("McpServer")),
        ...(yield* sentryBindings("McpServer")).env,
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
