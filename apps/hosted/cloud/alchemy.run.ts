import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as Command from "alchemy/Command";
import * as Axiom from "alchemy/Axiom";
import * as Planetscale from "alchemy/Planetscale";
import * as Neon from "alchemy/Neon";
import * as Docker from "alchemy/Docker";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Effect, Layer, Option } from "effect";
import AppPages from "./src/app-ui.ts";
import { appUiAddressScheme } from "@executor-js/hosted-server/app-ui";
import { cloudAppUiBase } from "./src/contracts/app-ui.ts";
import ApiLive, { Api } from "./src/main.ts";
import AppCompilerLive from "./src/compiler.ts";
import DashboardLive from "./src/dashboard.ts";
import FormatterLive from "./src/formatter.ts";
import AuthoringLive from "./src/authoring.ts";
import AppDataLive from "./src/app-data.ts";
import ArtifactsCredentialsLive from "./src/artifacts-credentials.ts";
import McpServerLive from "./src/mcp-server.ts";
import EdgeLive from "./src/edge.ts";
import MarketingLive from "./src/marketing.ts";
import { Marketing } from "./src/infrastructure/marketing-worker.ts";
import { Edge } from "./src/infrastructure/edge-worker.ts";
import { McpServer } from "./src/infrastructure/mcp-server-worker.ts";
import { mcpSessionRetirementGate } from "./src/infrastructure/mcp-session-release.ts";
import AppDomainControllerLive from "./src/app-domains.ts";
import { AppDomainController } from "./src/infrastructure/app-domain-controller-worker.ts";
import InvocationTelemetryLive from "./src/invocation-telemetry.ts";
import { databaseInfrastructure } from "./src/infrastructure/database.ts";
import AppsControlLive from "./src/apps-control.ts";
import { AppsControl } from "./src/infrastructure/apps-control-worker.ts";
import { appsPlatformEnabled } from "./src/infrastructure/apps-platform-setting.ts";
import { bindAppsPlatform } from "./src/infrastructure/apps-platform-bindings.ts";
import { developmentWeb } from "./src/infrastructure/development.ts";
import { authEmailInfrastructure } from "./src/infrastructure/email.ts";
import { uploadCloudSourceMaps } from "./src/infrastructure/sentry.ts";
import { stackState } from "./src/infrastructure/state.ts";
import {
  AppDomainLifecycle,
  AppDomainLifecycleProvider,
  ResumeAppDomains,
} from "./src/infrastructure/app-domain-lifecycle.ts";
import { appDomainControlSecret } from "./src/infrastructure/app-domain-control.ts";
import { cloudOrigin, productionStage, stageName } from "./src/infrastructure/stage.ts";
import { AppCatalog } from "./src/infrastructure/app-catalog.ts";
import { productionOAuthProxyCheck } from "./src/infrastructure/deploy-settings.ts";
import { testStageEdge, testStageRoleHostRecords } from "./src/infrastructure/role-hosts.ts";
import {
  ExecutorShHostnameProvider,
  executorShHostname,
} from "./src/infrastructure/executor-sh.ts";

export const cloudWorkers = Layer.mergeAll(
  ApiLive,
  AppCompilerLive,
  DashboardLive,
  FormatterLive,
  AuthoringLive,
  AppDataLive,
  ArtifactsCredentialsLive,
  McpServerLive,
  AppDomainControllerLive,
  InvocationTelemetryLive,
  EdgeLive,
  MarketingLive,
);

const withAppsControl = Layer.merge(cloudWorkers, AppsControlLive);

export default Alchemy.Stack(
  "executor-next-hosted",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      Command.providers(),
      AppDomainLifecycleProvider(),
      ExecutorShHostnameProvider(),
      Docker.providers(),
      Layer.unwrap(
        AlchemyContext.pipe(
          Effect.map(({ dev }) =>
            dev
              ? Layer.empty
              : Layer.mergeAll(Planetscale.providers(), Neon.providers(), Axiom.providers()),
          ),
        ),
      ),
    ),
    state: stackState,
  },
  Effect.gen(function* () {
    yield* productionOAuthProxyCheck.pipe(Effect.orDie);
    yield* appsPlatformEnabled.pipe(Effect.orDie);
    const deployedStage = yield* stageName;
    yield* Effect.sync(() => {
      if (deployedStage._tag === "Some") process.env.ALCHEMY_STAGE = deployedStage.value;
    });
    yield* mcpSessionRetirementGate.pipe(Effect.orDie);
    yield* databaseInfrastructure;
    if (yield* appsPlatformEnabled.pipe(Effect.orDie)) yield* AppsControl;
    yield* authEmailInfrastructure.pipe(Effect.orDie);
    const api = yield* Api;
    if (!(yield* AlchemyContext).dev) {
      const marketing = yield* Marketing;
      yield* testStageRoleHostRecords;
      if (Option.getOrUndefined(yield* stageName) === productionStage) yield* AppCatalog;
      const edge = Option.isSome(yield* testStageEdge) ? yield* Edge : undefined;
      yield* executorShHostname({ gateway: marketing.workerName, edge: edge?.workerName });
    }
    const appBase = yield* cloudAppUiBase.pipe(Effect.orDie);
    if (appBase !== undefined) {
      const pages = yield* AppPages;
      yield* uploadCloudSourceMaps("app-pages", pages.hash).pipe(Effect.orDie);
      if (
        !(yield* AlchemyContext).dev &&
        (yield* appUiAddressScheme.pipe(Effect.orDie)) === "nested"
      ) {
        const controller = yield* AppDomainController;
        const lifecycle = yield* AppDomainLifecycle("AppDomains", {
          origin: yield* cloudOrigin.pipe(Effect.orDie),
          workerName: api.workerName,
          deployment: api.hash,
          controller: controller.hash,
        });
        yield* ResumeAppDomains({
          origin: lifecycle.origin,
          secret: (yield* appDomainControlSecret).text,
          deployment: api.hash,
          controller: controller.hash,
        });
      }
    }
    if (yield* appsPlatformEnabled.pipe(Effect.orDie))
      yield* bindAppsPlatform({
        controlPlane: [api, yield* McpServer],
        accounts: api,
        pages: appBase === undefined ? undefined : yield* AppPages,
        addressStatus: [yield* McpServer, yield* AppsControl],
        appsControl: yield* AppsControl,
      });
    yield* uploadCloudSourceMaps("api", api.hash).pipe(Effect.orDie);
    yield* uploadCloudSourceMaps("mcp-server", (yield* McpServer).hash).pipe(Effect.orDie);
    return { url: (yield* AlchemyContext).dev ? yield* developmentWeb(api.url) : api.url };
  }).pipe(
    Effect.provide(
      Layer.unwrap(
        appsPlatformEnabled.pipe(
          Effect.orDie,
          Effect.map((on) =>
            on ? withAppsControl : (cloudWorkers as unknown as typeof withAppsControl),
          ),
        ),
      ),
    ),
  ),
);
