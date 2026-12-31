import { requestBodyLimits, withRequestBodyLimit } from "@executor-js/utils/request-body";
import { appsHostPlane, newFormatDeclared } from "@executor-js/apps-host/portable";
import { withSourceWarnings } from "@executor-js/app-management";
import { localSourceFormatter } from "@executor-js/app-management/source-format";
import { mcpWhoamiPath } from "@executor-js/mcp-auth";
import {
  publishedSkillRoutes,
  readExecutorSkills,
  readNewFormatReference,
} from "@executor-js/app-templates/executor";
import { withShownReads } from "./shown-reads.ts";
import { localAppBrowserHandlers } from "./app-browser.ts";
import { accountChoiceRejections } from "./account-choice.ts";
import { startupPhase } from "./startup-diagnostics.ts";
import {
  startScheduleWorker,
  defaultScheduleWorkerOptions,
  ScheduleObservation,
  deliverEvents,
  repeatEvery,
} from "@executor-js/sdk/scheduling";
import { localScheduleHandlers } from "./schedules.ts";
import {
  localToolCallHandlers,
  localToolCallLog,
  localToolCallReads,
  oauthAgentIcons,
  oauthAgentLookup,
} from "./tool-call-log.ts";
import { localMcpApproval } from "./mcp-approvals.ts";
import { makeLocalMcpOAuth, type LocalMcpOAuth } from "./mcp-oauth.ts";
import { localEventAuthority } from "./events.ts";
import { localMcpConnectionHandlers } from "./mcp-connections.ts";
import { localAppManagement } from "./app-management.ts";
import {
  expireIdleAgentGrants,
  runStartupDataSteps,
  startupAppsHostContractRebuild,
} from "@executor-js/app-management/data-steps";
import { SqlClient } from "effect/sql";

import {
  WorkflowHost,
  RepositoryHost,
  type Executor,
  AccountNotFound,
  AppNotFound,
  createExecutor,
  httpEventSender,
  makeDeclarationCache,
  declarationConfig,
  toEffectRuntime,
  executorHandlers,
  webhookCallback,
  EVENT_RELAY_PATH,
  eventRelayCallback,
  CurrentActor,
  hostedExecutorOrigin,
  remoteRegistry,
  requestRejections,
  appsPlatformOn,
  appsHostHolds,
  refusingNewFormat,
  AppId,
} from "@executor-js/sdk/core";
import { filesystemBlobStore, workerdApps } from "@executor-js/sdk/node";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { catalogFeedSetting } from "@executor-js/catalog";
import {
  Clock,
  Config,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Result,
  Deferred,
  Scope,
  Stream,
} from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { recordRequestRejections, requestTiming } from "@executor-js/telemetry/http";
import { safeHttpClient } from "@executor-js/utils/safe-fetch";
import type { HostEgress } from "@executor-js/utils/url-policy";
import { HttpApiBuilder } from "effect/http-api";
import type { LocalServerOptions } from "../contracts/server.ts";
import type { ServerConfig } from "../contracts/config.ts";
import { StartupFailed } from "../contracts/startup.ts";
import { nameStoppedHelper } from "./stopped-helper.ts";
import { openStorage } from "./storage.ts";
import { installExecutorApp } from "./executor-app.ts";
import { shippedFramework } from "./shipped-framework.ts";
import { localSkills } from "./app-browser.ts";
import { commandApprovals } from "./command-approvals.ts";
import { localCommandRoutes } from "./local-command-routes.ts";
import { loginPath } from "./login-path.ts";
import { localCommands } from "./local-commands.ts";
import { serviceVersion } from "./service-files.ts";
import { localMcp } from "./mcp.ts";
import { dashboard } from "./dashboard.ts";
import {
  makeLocalAuth,
  authHandlers,
  localBearer,
  localRequest,
  sessionCookie,
  requestOrigin,
  type LocalAuth,
} from "./auth.ts";
import { LocalWebhookSetupApi } from "../contracts/webhook-setup.ts";
import { localWebhookSetupHandlers } from "./webhook-setup.ts";
import { DesktopReturnApi } from "../contracts/desktop-return.ts";
import { makeDesktopReturns } from "./desktop-return.ts";
import { onePasswordSource } from "../contracts/one-password.ts";
import { openOnePassword } from "./one-password.ts";
import { guardedByOnePassword } from "./saved-catalog.ts";
import { onePasswordHandlers } from "./one-password-handlers.ts";
import { accountConnectHandlers, connectForApp } from "./account-connections.ts";
import { localOwner } from "./owners.ts";
import { appUi } from "./app-ui.ts";
import { appAuthentication, appRequest } from "./app-auth.ts";
import { appFromHost } from "../contracts/app-ui.ts";
import {
  AppUiApi,
  appIconRoute,
  appMenuBarRoute,
  executorServerIdentityPath,
  type ExecutorServerIdentity,
} from "apps/ui/contracts";
import {
  sameOrigins,
  serverIdentity,
  serverIdentityResponse,
} from "@executor-js/utils/server-identity";
import { appSignInCallbackPath } from "apps/ui/auth";
import { DashboardApi, OAuthCallbackPath } from "../contracts/dashboard.ts";
import { LocalAuthApi, LocalConfigurationError, LocalInstallation } from "../contracts/auth.ts";
import { AccountConnectApi } from "../contracts/account-connections.ts";
import { browserTelemetry } from "./telemetry.ts";
import { webFiles } from "./web.ts";
import { withHostPipeline } from "@executor-js/dashboard-start/in-process";
import { layerBuildHeader } from "@executor-js/dashboard-start/build-header";
import { LocalExecutorApi, localManagementDocument } from "../contracts/management.ts";
import { bundledGit, nativeRepositories, systemGit } from "@executor-js/app-source/node";
import { feedbackDisabled } from "@executor-js/telemetry/product-analytics";
import { LocalFeedbackApi } from "../contracts/feedback.ts";
import { localAnalytics, observeLocalExecutor, scheduleAnalytics } from "./product-analytics.ts";
import { linkedOperation, localActor, localResourceLifecycle } from "./app-accounts.ts";
import {
  localAppAddress,
  localNewFormatAccounts,
  localOperator,
  localPagesAccess,
  withLocalAppsHost,
} from "./apps-host.ts";
import {
  appRecordsHandlers,
  appsHostAppView,
  viewAsExecutor,
  appsHostDashboard,
  appsHostPages,
  appsHostUiIcon,
  appsHostUiPages,
  LocalRecordsApi,
  localRecordsAccess,
} from "@executor-js/apps-host";

const installationIdentity = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const installation = yield* fs.readFileString(path.join(directory, "installation.json")).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(LocalInstallation))),
      Effect.mapError(
        () =>
          new LocalConfigurationError({
            reason: "io",
            message:
              "Executor could not read its installation record, which identifies this server to the desktop app. Check the data directory permissions.",
          }),
      ),
    );
    const identity: Omit<ExecutorServerIdentity, "origins"> = yield* serverIdentity(
      "local",
      installation.id,
    );
    return identity;
  });

export const localApi = (
  config: ServerConfig,
  crypto: Crypto,
  existingAuth:
    | LocalAuth
    | Effect.Effect<LocalAuth, StartupFailed | LocalConfigurationError>
    | undefined,
  options: LocalServerOptions & { readonly dataAccepted?: Deferred.Deferred<void> },
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const directory = path.resolve(config.directory);
      const authWork =
        existingAuth === undefined
          ? makeLocalAuth(crypto, config.directory, config.encryptionKey)
          : Effect.isEffect(existingAuth)
            ? existingAuth
            : Effect.succeed(existingAuth);
      const boot = yield* Effect.all(
        {
          auth: authWork,
          serverId: installationIdentity(directory),
          opened: openStorage(directory, options.dataAccepted),
          appsPlatform: appsPlatformOn,
          httpClient: safeHttpClient(config.urlPolicy),
          framework: shippedFramework.pipe(startupPhase("runtime")),
          publicSkills: readExecutorSkills,
        },
        { concurrency: "unbounded" },
      );
      const auth = boot.auth;
      const serverId = boot.serverId;
      const { storage, sql } = boot.opened;
      const appsPlatform = boot.appsPlatform;
      const httpClient = boot.httpClient;
      const framework = boot.framework;
      const publicSkills = boot.publicSkills;
      const localAccounts = appsPlatform ? yield* localNewFormatAccounts(sql) : undefined;
      const egress: HostEgress = { policy: config.urlPolicy, client: httpClient };
      const blobs = filesystemBlobStore({ directory: path.join(directory, "builds") });
      const ready = yield* Deferred.make<Executor>();
      const registry = remoteRegistry(
        yield* Config.String("EXECUTOR_REGISTRY_URL").pipe(
          Config.withDefault(hostedExecutorOrigin),
        ),
      );
      const git = Option.match(
        yield* Config.NonEmptyString("EXECUTOR_GIT_DIRECTORY").pipe(Config.option),
        { onNone: () => systemGit, onSome: bundledGit },
      );
      const repositories = nativeRepositories(
        path.join(directory, "repositories"),
        git,
        appsPlatform,
      );
      const server = yield* Scope.Scope;
      const evaluation = yield* declarationConfig;
      const grants = yield* Deferred.make<LocalMcpOAuth>();
      const approvals = yield* commandApprovals({
        directory,
        platform: process.platform,
        encryptionKey: config.encryptionKey,
      });
      const remembered = makeDeclarationCache(evaluation.limits);
      const clock = yield* Clock.Clock;
      const commandPath = loginPath(process.platform, process.env);
      const commands = yield* localCommands({
        notYet: (app) => remembered.changed(app, clock.currentTimeMillisUnsafe()),
        exists: (app) =>
          Deferred.await(ready).pipe(
            Effect.flatMap((executor) => executor.apps.get({ app: AppId.make(app) })),
            Effect.as(true),
            Effect.catchTag("AppNotFound", () => Effect.as(approvals.forget(app), false)),
            Effect.runPromise,
          ),
        gate: ({ app, command, secrets }) =>
          Effect.runPromise(approvals.check(app, command, secrets)),
        path: commandPath,
        version: yield* serviceVersion,
      });
      const booted = yield* Effect.all(
        {
          runtime: workerdApps({
            directory: path.join(directory, "workerd"),
            blobs,
            executor: Deferred.await(ready),
            allowPrivateAppFetch: true,
            localCommands: commands.handler,
            encryptionKey: config.encryptionKey,
            ...Option.match(framework, {
              onNone: () => ({}),
              onSome: (shipped) => ({ framework: shipped }),
            }),
            ...Option.match(yield* Config.String("EXECUTOR_NPM_REGISTRY").pipe(Config.option), {
              onNone: () => ({}),
              onSome: (registry) => ({ npmRegistry: registry }),
            }),
          }).pipe(
            nameStoppedHelper(path.resolve(directory, "diagnostics", "executor-local.jsonl")),
            startupPhase("runtime"),
          ),
          oauth: makeLocalMcpOAuth(config, auth, crypto),
          analytics: localAnalytics({
            directory,
            product: options.product,
            platform: options.platform ?? { os: "unknown", arch: "unknown" },
            sql,
          }),
          newFormatReference: appsPlatform ? readNewFormatReference : Effect.succeed(undefined),
          web: options.web === undefined ? webFiles : Effect.succeed(options.web),
          catalogFeedUrl: catalogFeedSetting,
          desktopReturns: makeDesktopReturns(config),
        },
        { concurrency: "unbounded" },
      );
      const { runtime, workflows, declarations } = booted.runtime;
      const oauth = booted.oauth;
      const analytics = booted.analytics;
      const onePassword = yield* openOnePassword(
        directory,
        config.encryptionKey,
        storage.reactivity.write([onePasswordSource], Effect.void),
      );
      const executor = yield* createExecutor({
        database: storage,
        credentialSources: { [onePasswordSource]: onePassword.source },
        secret: config.encryptionKey,
        origin: config.webhookOrigin ?? config.browserOrigin ?? `http://localhost:${config.port}`,
        git: repositories,
        markdown: markdownRefusals,
        hooks: {
          ...localResourceLifecycle(Deferred.await(ready), sql),
          appRemoving: (app) => Effect.sync(() => commands.removed(app)),
          ...(localAccounts === undefined ? {} : { newFormatAccounts: localAccounts.links }),
        },
        blobs,
        runtime,
        workflows,
        registry,
        cache: {
          memory: remembered,
          durable: declarations,
          toolListings: evaluation.toolListings,
        },
        background: (work) => Effect.forkIn(work, server).pipe(Effect.as(true)),
        events: {
          sender: httpEventSender(egress),
          authorize: localEventAuthority(Deferred.await(grants)),
          allowInsecureCallbacks: config.urlPolicy.allowLoopbackHttp,
          ...(appsPlatform ? { newFormatDeclared: newFormatDeclared(sql) } : {}),
        },
        oauth: {
          httpClient,
          clientName: "Executor Local",
          urlPolicy: config.urlPolicy,
          ...(config.oauthClientMetadataUrl === undefined
            ? {}
            : { clientMetadataUrl: config.oauthClientMetadataUrl }),
        },
      }).pipe(
        startupPhase("sdk"),
        Effect.flatMap((built) =>
          localAccounts === undefined
            ? Effect.succeed(refusingNewFormat(built, appsHostHolds(sql)))
            : withLocalAppsHost(
                sql,
                storage,
                directory,
                config,
                localAccounts,
                repositories.blob,
                commandPath,
              )(built),
        ),
      );
      yield* Deferred.succeed(ready, executor);
      const observed = (source: "mcp" | "api" | "dashboard" | "app_ui") =>
        observeLocalExecutor(executor, analytics, source);
      const appsHostContractRebuild = yield* startupAppsHostContractRebuild(
        appsHostPlane(executor),
      );
      yield* runStartupDataSteps(
        {
          executor,
          ...(appsHostContractRebuild === undefined ? {} : { appsHostContractRebuild }),
        },
        "private_local",
      ).pipe(Effect.provideService(SqlClient.SqlClient, sql), startupPhase("data-steps"));
      yield* Effect.forkScoped(
        expireIdleAgentGrants(oauth.agentGrants).pipe(
          repeatEvery("1 day", "Idle agent grant expiry failed"),
        ),
      );
      yield* Effect.forkScoped(
        executor[RepositoryHost].recover.pipe(
          repeatEvery("10 seconds", "App repository recovery failed"),
        ),
      );
      yield* Effect.forkScoped(
        executor[WorkflowHost].reconcile.pipe(
          repeatEvery("5 seconds", "Workflow queue reconciliation failed"),
        ),
      );
      const scheduleConcurrency = yield* Config.Number("EXECUTOR_SCHEDULE_CONCURRENCY").pipe(
        Config.withDefault(defaultScheduleWorkerOptions.concurrency),
      );
      const scheduler = startScheduleWorker(executor, () => Effect.void, {
        ...defaultScheduleWorkerOptions,
        runner: "local",
        concurrency: scheduleConcurrency,
      });
      const { wakeWebhookSources } = yield* analytics === undefined
        ? scheduler
        : scheduler.pipe(Effect.provideService(ScheduleObservation, scheduleAnalytics(analytics)));
      const managed = yield* installExecutorApp(executor, sql, config);
      const access = HttpRouter.middleware((httpEffect) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.headers.origin !== undefined)
            return HttpServerResponse.empty({ status: 403 });
          if (!localBearer(config, request.headers.authorization)) {
            return HttpServerResponse.empty({ status: 401 });
          }
          const pathname = yield* Effect.try(() =>
            decodeURIComponent(new URL(request.url, "http://localhost").pathname),
          ).pipe(Effect.result);
          if (Result.isFailure(pathname)) return HttpServerResponse.empty({ status: 400 });
          const target = pathname.success.replace(/\/$/, "");
          if (/^\/v1\/scheduled-runs\/[^/]+\/approval$/.test(target))
            return HttpServerResponse.empty({ status: 403 });
          if (
            (request.method === "DELETE" && target === `/v1/apps/${managed.app}`) ||
            (request.method === "PATCH" && target === `/v1/apps/${managed.app}/name`) ||
            ((request.method === "DELETE" || request.method === "PATCH") &&
              target === `/v1/accounts/${managed.account}`)
          )
            return HttpServerResponse.empty({ status: 403 });
          return yield* httpEffect;
        }),
      );
      yield* Deferred.succeed(grants, oauth);
      yield* Effect.forkScoped(deliverEvents(executor));
      const toolCallLog = localToolCallLog(sql, () => Effect.succeed(undefined), server);
      const agentLookup = oauthAgentLookup(oauth);
      const agentToolCallLog = (grant: string) =>
        Effect.map(Effect.cached(agentLookup(grant)), (agent) =>
          localToolCallLog(sql, () => agent, server),
        );
      yield* Effect.forkScoped(
        toolCallLog.prune.pipe(repeatEvery("1 day", "Tool call log pruning failed")),
      );
      const mcp = yield* localMcp(
        sql,
        observed("mcp"),
        config.mcp,
        config,
        oauth,
        appsPlatform,
        agentToolCallLog,
      );
      const newFormat = appsPlatform
        ? appsHostDashboard(executor, { caller: Effect.succeed(localOperator) })
        : undefined;
      const shown = (seen: Executor) =>
        newFormat === undefined ? seen : viewAsExecutor(newFormat.view(seen));
      const handlersOf = (seen: Executor) => executorHandlers(withShownReads(seen, shown(seen)));
      const api = observed("api");
      const linked = linkedOperation(sql, api);
      const commandRoutes = localCommandRoutes(api, config, approvals, commands.answered);
      const programmatic = Layer.mergeAll(
        HttpRouter.add(
          "GET",
          "/openapi.json",
          HttpServerResponse.jsonUnsafe(localManagementDocument(appsPlatform)),
        ),
        HttpApiBuilder.layer(LocalExecutorApi).pipe(
          Layer.provide(
            handlersOf({
              ...api,
              tools: {
                ...api.tools,
                list: linked(api.tools.list),
                index: linked(api.tools.index),
                get: linked(api.tools.get),
                call: (input, options) =>
                  toolCallLog
                    .call({ source: "api-key" }, input, linked(api.tools.call)(input, options))
                    .pipe(Effect.flatMap(({ exit }) => exit)),
                resume: (input, options) =>
                  toolCallLog
                    .resume(input.requestId, api.tools.resume(input, options))
                    .pipe(Effect.flatMap(({ exit }) => exit)),
              },
              skills: localSkills(sql, api),
              appData: {
                ...api.appData,
                query: linked(api.appData.query),
                mutate: linked(api.appData.mutate),
                subscribe: (input) =>
                  Effect.succeed(Stream.unwrap(linked(api.appData.subscribe)(input))),
              },
              schedules: {
                ...api.schedules,
                definitions: (input) =>
                  linked(api.schedules.definitions)({ ...input, actor: localActor }),
              },
              webhooks: { ...api.webhooks, definitions: linked(api.webhooks.definitions) },
              apps: {
                ...api.apps,
                workflows: { ...api.apps.workflows, list: linked(api.apps.workflows.list) },
                workflowRuns: {
                  ...api.apps.workflowRuns,
                  start: linked(api.apps.workflowRuns.start),
                },
                create: (input) => api.apps.create({ ...input, owner: localOwner }),
                copy: (input) => api.apps.copy({ ...input, owner: localOwner }),
                deploy: (input) =>
                  input.app === undefined
                    ? api.apps.deploy({ ...input, owner: localOwner })
                    : withSourceWarnings(api.apps, input, api.apps.deploy(input)),
              },
              oauthClients: {
                ...api.oauthClients,
                register: (input) => api.oauthClients.register({ ...input, owner: localOwner }),
              },
              accountConnections: {
                ...api.accountConnections,
                create: (input) => {
                  if (input.account === managed.account)
                    return Effect.fail(new AccountNotFound({ account: input.account }));
                  if (input.target.app === managed.app)
                    return Effect.fail(new AppNotFound({ app: input.target.app }));
                  return connectForApp(executor, managed.app, input);
                },
              },
            }),
          ),
          Layer.provide(accountChoiceRejections),
        ),
        commandRoutes.adding,
        HttpApiBuilder.layer(LocalFeedbackApi).pipe(
          Layer.provide(
            HttpApiBuilder.group(LocalFeedbackApi, "feedback", (handlers) =>
              Effect.succeed(
                handlers.handle("submit", ({ payload }) =>
                  analytics === undefined
                    ? Effect.fail(feedbackDisabled())
                    : analytics
                        .submit("feedback_submitted", { message: payload.message })
                        .pipe(Effect.as({ status: "accepted" as const })),
                ),
              ),
            ),
          ),
        ),
      ).pipe(Layer.provide(access.layer));
      const recordsAccess = HttpRouter.middleware((httpEffect) =>
        Effect.gen(function* () {
          const request = yield* localRequest(config.port, config.browserOrigin).pipe(
            Effect.option,
          );
          if (Option.isNone(request)) return HttpServerResponse.empty({ status: 403 });
          const bearer = localBearer(config, request.value.headers.authorization);
          const session =
            bearer || (yield* auth.valid(request.value.cookies[sessionCookie(config)]));
          if (!session) return HttpServerResponse.empty({ status: 401 });
          return (yield* httpEffect).pipe(
            HttpServerResponse.setHeader("cache-control", "no-store"),
          );
        }),
      );
      const records = appsPlatform
        ? HttpApiBuilder.layer(LocalRecordsApi).pipe(
            Layer.provide(appRecordsHandlers(executor, localRecordsAccess).local),
            Layer.provide(recordsAccess.layer),
          )
        : Layer.empty;
      const signIn = yield* appAuthentication(
        appsPlatform ? viewAsExecutor(appsHostAppView(executor)) : executor,
        auth,
        config,
        crypto,
      );
      const ui = appUi(
        observed("app_ui"),
        sql,
        storage.reactivity,
        toEffectRuntime(runtime, blobs),
        config,
        auth,
        signIn.begin,
      );
      const privateResponses = HttpRouter.middleware((response) =>
        response.pipe(
          Effect.map((response) =>
            response.pipe(
              HttpServerResponse.setHeader("cache-control", "no-store"),
              HttpServerResponse.setHeader("referrer-policy", "no-referrer"),
            ),
          ),
        ),
      );
      const appOriginAccess = HttpRouter.middleware((response) =>
        appRequest(config.port).pipe(
          Effect.result,
          Effect.flatMap((access) =>
            Result.isFailure(access)
              ? Effect.succeed(HttpServerResponse.jsonUnsafe(access.failure, { status: 403 }))
              : response,
          ),
        ),
      );
      const notFound = HttpServerResponse.empty({ status: 404 });
      const appRoutes = Layer.mergeAll(
        HttpApiBuilder.layer(AppUiApi).pipe(
          Layer.provide(ui.api),
          Layer.provide(ui.authenticated.layer),
        ),
        HttpRouter.add("POST", "/_executor/api/telemetry/traces", ui.telemetry("traces")),
        HttpRouter.add("POST", "/_executor/api/telemetry/logs", ui.telemetry("logs")),
        HttpRouter.add("GET", appSignInCallbackPath, signIn.callback),
        HttpRouter.add("GET", "/_executor/version", ui.versions),
        HttpRouter.add("GET", "/_executor/assets/:version/*", ui.asset),
        HttpRouter.add("GET", appMenuBarRoute, ui.menuBar),
        HttpRouter.add("GET", appIconRoute, ui.icon),
        HttpRouter.add("GET", "/_executor/*", notFound),
        HttpRouter.add("GET", "/dashboard/*", notFound),
        HttpRouter.add("GET", "/auth/*", notFound),
        HttpRouter.add("GET", "/v1/*", notFound),
        HttpRouter.add("GET", "/mcp/*", notFound),
        HttpRouter.add("GET", "*", ui.page),
      ).pipe(Layer.provide(appOriginAccess.layer), Layer.provide(privateResponses.layer));
      const dashboardApi = dashboard(
        shown(observed("dashboard")),
        sql,
        storage.reactivity,
        config,
        auth,
        egress,
        {
          catalogFeedUrl: booted.catalogFeedUrl,
          managedApp: managed.app,
          managedAccount: managed.account,
          wakeWebhookSources,
          toolCallLog,
          onePassword,
          ...(newFormat === undefined
            ? {}
            : { appsHost: { facts: newFormat.facts, setup: newFormat.setup } }),
          uiPages: appsHostUiPages(executor, ui.pages),
          uiIcon: appsHostUiIcon(executor, ui.dashboardIcon),
        },
      );
      const web = booted.web;
      const desktopReturns = booted.desktopReturns;
      const authoring = yield* localAppManagement(
        config,
        auth,
        managed.app,
        { executor: api },
        publicSkills,
        booted.newFormatReference,
      );
      const productRoutes = Layer.mergeAll(
        layerBuildHeader,
        publishedSkillRoutes(Effect.succeed(publicSkills)),
        HttpApiBuilder.layer(LocalWebhookSetupApi).pipe(
          Layer.provide(localWebhookSetupHandlers(executor, config, auth, wakeWebhookSources)),
        ),
        HttpApiBuilder.layer(DesktopReturnApi).pipe(Layer.provide(desktopReturns.handlers)),
        commandRoutes.questions,
        HttpRouter.add("*", "/api/webhooks/:appId/:subscriptionId", webhookCallback(executor)),
        HttpRouter.add("POST", `${EVENT_RELAY_PATH}/:subscriptionId`, eventRelayCallback(executor)),
        authoring,
        options.devtools === undefined ? Layer.empty : options.devtools(auth, config),
        HttpRouter.add(
          "POST",
          "/dashboard/api/telemetry/traces",
          browserTelemetry(config, "traces"),
        ),
        HttpRouter.add("POST", "/dashboard/api/telemetry/logs", browserTelemetry(config, "logs")),
        programmatic,
        records,
        HttpRouter.add("*", "/mcp", mcp.http),
        HttpRouter.add("GET", mcpWhoamiPath, mcp.whoami),
        HttpRouter.add("*", "/api/auth/*", oauth.handler),
        HttpRouter.add(
          "GET",
          executorServerIdentityPath,
          localRequest(config.port, config.browserOrigin).pipe(
            Effect.map((request) =>
              serverIdentityResponse(
                serverId,
                sameOrigins(
                  config.browserOrigin !== undefined &&
                    requestOrigin(config, request) === config.browserOrigin
                    ? config.browserOrigin
                    : `http://${request.headers.host}`,
                ),
                "no-store",
              ),
            ),
            Effect.catchTag("AuthForbidden", () =>
              Effect.succeed(
                HttpServerResponse.empty({ status: 403, headers: { "cache-control": "no-store" } }),
              ),
            ),
          ),
        ),
        HttpRouter.add("GET", "/.well-known/oauth-protected-resource", oauth.protectedResource),
        HttpRouter.add("GET", "/.well-known/oauth-protected-resource/mcp", oauth.protectedResource),
        HttpRouter.add("GET", "/.well-known/oauth-authorization-server", oauth.metadata),
        HttpRouter.add("GET", "/.well-known/oauth-authorization-server/api/auth", oauth.metadata),
        HttpRouter.add("GET", "/mcp/authorize", web.document),
        HttpRouter.add("GET", "/mcp/approve/:requestId", web.document),
        HttpRouter.add(
          "GET",
          "/dashboard/api/mcp/approvals/:requestId",
          localMcpApproval(mcp.approvals, auth, config, sql, executor, oauth),
        ),
        HttpRouter.add(
          "POST",
          "/dashboard/api/mcp/approvals/:requestId",
          localMcpApproval(mcp.approvals, auth, config, sql, executor, oauth),
        ),
        HttpApiBuilder.layer(AccountConnectApi).pipe(
          Layer.provide(
            accountConnectHandlers(
              observed("dashboard"),
              config,
              crypto,
              managed,
              auth,
              onePassword,
            ),
          ),
          Layer.provide(privateResponses.layer),
        ),
        appsHostPages(
          executor,
          localPagesAccess(config, auth, guardedByOnePassword(executor, onePassword)),
        ),
        HttpApiBuilder.layer(DashboardApi).pipe(
          Layer.provide(dashboardApi.handlers),
          Layer.provide(localScheduleHandlers(shown(executor), sql, config, auth, onePassword)),
          Layer.provide(localAppBrowserHandlers(shown(executor), sql, onePassword)),
          Layer.provide(localMcpConnectionHandlers(executor, sql, oauth)),
          Layer.provide(onePasswordHandlers(onePassword, config, auth)),
          Layer.provide(
            localToolCallHandlers(localToolCallReads(sql, executor, oauthAgentIcons(oauth))),
          ),
          Layer.provide(dashboardApi.access),
          HttpRouter.provideRequest(localSourceFormatter),
        ),
        HttpApiBuilder.layer(LocalAuthApi).pipe(
          Layer.provide(authHandlers(auth, config)),
          Layer.provide(privateResponses.layer),
        ),
        HttpRouter.add("GET", "/", web.document),
        HttpRouter.add("GET", "/apps", web.document),
        HttpRouter.add("GET", "/apps/:app", web.document),
        HttpRouter.add("GET", "/app-auth", signIn.signIn(web.document)),
        HttpRouter.add("GET", "/apps/:app/setup", web.document),
        HttpRouter.add("GET", "/apps/:app/delete", web.document),
        HttpRouter.add("GET", "/connections", web.document),
        HttpRouter.add("GET", "/connections/:connection", web.document),
        HttpRouter.add("GET", "/activity", web.document),
        HttpRouter.add("GET", "/approvals", web.document),
        HttpRouter.add("GET", "/approvals/:run", web.document),
        HttpRouter.add("GET", "/account-connect/:connection", web.document),
        HttpRouter.add("GET", "/accounts", web.document),
        HttpRouter.add("GET", "/accounts/:account", web.document),
        HttpRouter.add("GET", "/accounts/:account/disconnect", web.document),
        HttpRouter.add("GET", "/webhooks/:app/:subscription", web.document),
        HttpRouter.add("GET", OAuthCallbackPath, desktopReturns.callback(web.document)),
        HttpRouter.add("GET", "/favicon.png", web.favicon),
        HttpRouter.add("GET", "/assets/:name", web.asset),
        HttpRouter.add("GET", "*", web.fallback),
      ).pipe(Layer.provide(requestRejections));
      const appHandler = yield* HttpRouter.toHttpEffect(appRoutes).pipe(
        Effect.provideService(Layer.CurrentMemoMap, yield* Layer.makeMemoMap),
      );
      const productHandler = yield* HttpRouter.toHttpEffect(productRoutes).pipe(
        Effect.provideService(Layer.CurrentMemoMap, yield* Layer.makeMemoMap),
      );
      return HttpRouter.add(
        "*",
        "*",
        withHostPipeline(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            return yield* appFromHost(request.headers.host, config.port) === undefined
              ? productHandler
              : appsPlatform
                ? appHandler.pipe(
                    localAppAddress(executor, auth, config, signIn.begin),
                    requestTiming,
                  )
                : appHandler.pipe(requestTiming);
          }).pipe(
            withRequestBodyLimit(requestBodyLimits.toolInput),
            recordRequestRejections,
            Effect.provideService(CurrentActor, localActor),
          ),
        ),
      );
    }),
  );
