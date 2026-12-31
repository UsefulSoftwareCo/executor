import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as Command from "alchemy/Command";
import { Effect, Layer } from "effect";
import { cloudWorkers, deployableWorkers } from "../../alchemy.run.ts";
import { ApiApps } from "../api-apps.ts";
import { AppPagesApps } from "../app-pages-apps.ts";
import AppPages from "../app-ui.ts";
import { cloudAppUiBase } from "../contracts/app-ui.ts";
import { Api } from "../main.ts";
import { McpServerApps } from "../mcp-server-apps.ts";
import { AppCards } from "./app-cards-worker.ts";
import { AppCompiler } from "./compiler.ts";
import { AppData } from "./app-data-worker.ts";
import { AppDomainController } from "./app-domain-controller-worker.ts";
import { appsPlatformEnabled, namedOrganizationsRequested } from "./apps-platform-setting.ts";
import { ArtifactsCredentials } from "./artifacts-credentials-worker.ts";
import { Authoring } from "./authoring-worker.ts";
import { Dashboard } from "./dashboard-worker.ts";
import { Edge } from "./edge-worker.ts";
import { Formatter } from "./formatter-worker.ts";
import { InvocationTelemetry } from "./invocation-telemetry.ts";
import { Marketing } from "./marketing-worker.ts";
import { McpServer } from "./mcp-server-worker.ts";
import { cloudSite } from "./site.ts";
import { WebhookOverflow } from "./webhook-overflow-worker.ts";

export const deployableStack = Alchemy.Stack(
  "executor-next-hosted",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Command.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    yield* cloudSite;
    yield* Api;
    yield* Dashboard;
    yield* Marketing;
    yield* AppCards;
    yield* Edge;
    yield* Formatter;
    yield* Authoring;
    yield* AppCompiler;
    yield* AppData;
    yield* ArtifactsCredentials;
    yield* WebhookOverflow;
    yield* AppDomainController;
    yield* InvocationTelemetry;
    yield* McpServer;
    const appBase = yield* cloudAppUiBase.pipe(Effect.orDie);
    if (appBase !== undefined) yield* AppPages;
    const appsOn = yield* appsPlatformEnabled.pipe(Effect.orDie);
    const named = yield* namedOrganizationsRequested.pipe(Effect.orDie);
    if (appsOn && named.kind === "named") {
      yield* ApiApps;
      yield* McpServerApps;
      if (appBase !== undefined) yield* AppPagesApps;
    }
  }).pipe(
    Effect.provide(
      Layer.unwrap(
        Effect.all([
          appsPlatformEnabled.pipe(Effect.orDie),
          namedOrganizationsRequested.pipe(Effect.orDie),
        ]).pipe(
          Effect.map(([appsOn, named]) =>
            appsOn && named.kind === "named"
              ? deployableWorkers
              : (cloudWorkers as unknown as typeof deployableWorkers),
          ),
        ),
      ),
    ),
  ),
);
