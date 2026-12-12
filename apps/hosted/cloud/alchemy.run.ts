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
import { cloudAppUiBase } from "./src/contracts/app-ui.ts";
import ApiLive, { Api } from "./src/main.ts";
import ApiAppsLive, { ApiApps } from "./src/api-apps.ts";
import AppPagesAppsLive, { AppPagesApps } from "./src/app-pages-apps.ts";
import McpServerAppsLive, { McpServerApps } from "./src/mcp-server-apps.ts";
import { twinSessionsBinding } from "./src/infrastructure/mcp.ts";
import { twinBindings } from "./src/infrastructure/organization-route.ts";
import AppCompilerLive from "./src/compiler.ts";
import DashboardLive from "./src/dashboard.ts";
import FormatterLive from "./src/formatter.ts";
import AuthoringLive from "./src/authoring.ts";
import AppDataLive from "./src/app-data.ts";
import ArtifactsCredentialsLive from "./src/artifacts-credentials.ts";
import McpServerLive from "./src/mcp-server.ts";
import EdgeLive from "./src/edge.ts";
import MarketingLive from "./src/marketing.ts";
import AppCardsLive from "./src/app-cards.ts";
import { Marketing } from "./src/infrastructure/marketing-worker.ts";
import { Edge } from "./src/infrastructure/edge-worker.ts";
import { McpServer } from "./src/infrastructure/mcp-server-worker.ts";
import AppDomainControllerLive from "./src/app-domains.ts";
import { AppDomainController } from "./src/infrastructure/app-domain-controller-worker.ts";
import InvocationTelemetryLive from "./src/invocation-telemetry.ts";
import { databaseInfrastructure } from "./src/infrastructure/database.ts";
import AppsControlLive from "./src/apps-control.ts";
import { AppsControl } from "./src/infrastructure/apps-control-worker.ts";
import { AppsHost } from "./src/infrastructure/apps-platform.ts";
import {
  appsPlatformEnabled,
  namedOrganizationsRequested,
} from "./src/infrastructure/apps-platform-setting.ts";
import {
  bindAppsPlatform,
  bindNamedOrganizations,
} from "./src/infrastructure/apps-platform-bindings.ts";
import { developmentWeb } from "./src/infrastructure/development.ts";
import { authEmailInfrastructure } from "./src/infrastructure/email.ts";
import { DeployRecords } from "./src/infrastructure/deploy-records.ts";
import { stackState } from "./src/infrastructure/state.ts";
import {
  AppDomainLifecycle,
  AppDomainLifecycleProvider,
  ResumeAppDomains,
} from "./src/infrastructure/app-domain-lifecycle.ts";
import { appDomainControlSecret } from "./src/infrastructure/app-domain-control.ts";
import { cloudOrigin, productionStage, stageName } from "./src/infrastructure/stage.ts";
import { oauthProxyUrlCheck } from "./src/infrastructure/deploy-settings.ts";
import { forkDeploymentScope } from "./src/infrastructure/fork-config.ts";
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
  AppCardsLive,
);

export const deployableWorkers = Layer.mergeAll(
  cloudWorkers,
  ApiAppsLive,
  McpServerAppsLive,
  AppPagesAppsLive,
);

const withAppsControl = Layer.merge(cloudWorkers, AppsControlLive);

export const withTwins = Layer.merge(deployableWorkers, AppsControlLive);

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
    const alchemy = yield* AlchemyContext;
    if (!alchemy.dev) yield* forkDeploymentScope.pipe(Effect.orDie);
    if (!alchemy.dev && Option.getOrUndefined(yield* stageName) === productionStage)
      return yield* Effect.die(
        new Error(
          "Fork production hosting is disabled: this stack still depends on the upstream executor.sh edge, DNS, OAuth callback and service identities. Configure an operator-owned production topology before deploying the v2 stage.",
        ),
      );
    yield* oauthProxyUrlCheck.pipe(Effect.orDie);
    yield* appsPlatformEnabled.pipe(Effect.orDie);
    const deployedStage = yield* stageName;
    yield* Effect.sync(() => {
      if (deployedStage._tag === "Some") process.env.ALCHEMY_STAGE = deployedStage.value;
    });
    yield* databaseInfrastructure;
    if (yield* appsPlatformEnabled.pipe(Effect.orDie)) yield* AppsControl;
    yield* authEmailInfrastructure.pipe(Effect.orDie);
    const api = yield* Api;
    if (!(yield* AlchemyContext).dev) {
      const marketing = yield* Marketing;

      yield* testStageRoleHostRecords;
      const edge = Option.isSome(yield* testStageEdge) ? yield* Edge : undefined;
      yield* executorShHostname({ gateway: marketing.workerName, edge: edge?.workerName });
    }
    const appBase = yield* cloudAppUiBase.pipe(Effect.orDie);
    if (appBase !== undefined) {
      yield* AppPages;
      if (!(yield* AlchemyContext).dev) {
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
    const named = yield* namedOrganizationsRequested.pipe(Effect.orDie);
    const apiApps =
      (yield* appsPlatformEnabled.pipe(Effect.orDie)) && named.kind === "named"
        ? yield* ApiApps
        : undefined;
    const mcpServerApps = apiApps === undefined ? undefined : yield* McpServerApps;
    const appPagesApps =
      apiApps !== undefined && appBase !== undefined ? yield* AppPagesApps : undefined;
    if (apiApps !== undefined && mcpServerApps !== undefined && named.kind === "named")
      yield* bindNamedOrganizations({
        named,
        forwards: [
          { front: api, twin: apiApps, binding: twinBindings.api },
          ...(appPagesApps === undefined
            ? []
            : [
                {
                  front: yield* AppPages,
                  twin: appPagesApps,
                  binding: twinBindings["app-pages"],
                },
              ]),
        ],
        sessions: [
          {
            front: api,
            twin: mcpServerApps,
            binding: twinSessionsBinding,
            className: "McpSession",
            roles: { front: yield* McpServer },
          },
        ],
        listed: [yield* AppsControl, yield* AppsHost],
      });
    if (yield* appsPlatformEnabled.pipe(Effect.orDie))
      yield* bindAppsPlatform({
        controlPlane:
          apiApps === undefined || mcpServerApps === undefined
            ? [api, yield* McpServer]
            : [apiApps, mcpServerApps],
        accounts: apiApps ?? api,
        pages: appBase === undefined ? undefined : (appPagesApps ?? (yield* AppPages)),
        addressStatus: [mcpServerApps ?? (yield* McpServer), yield* AppsControl],
        appsControl: yield* AppsControl,
      });
    yield* McpServer;
    if (!(yield* AlchemyContext).dev) yield* DeployRecords;
    return { url: (yield* AlchemyContext).dev ? yield* developmentWeb(api.url) : api.url };
  }).pipe(
    Effect.provide(
      Layer.unwrap(
        Effect.all([
          appsPlatformEnabled.pipe(Effect.orDie),
          namedOrganizationsRequested.pipe(Effect.orDie),
        ]).pipe(
          Effect.map(([on, named]) =>
            on && named.kind === "named"
              ? withTwins
              : on
                ? (withAppsControl as unknown as typeof withTwins)
                : (cloudWorkers as unknown as typeof withTwins),
          ),
        ),
      ),
    ),
  ),
);
