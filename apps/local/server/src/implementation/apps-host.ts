import { markdownRefusals } from "@executor-js/sdk/markdown";
import {
  PageBuilder,
  PageBuildFailed,
  noPageBuilder,
  sandboxedPageBuilder,
  PageStore,
  appsHostForwarder,
  versionedInToday,
  e2eRequestHeader,
  TODAY_READ_FAILS_FOR_TEST,
  appsPackage,
  defaultFileLimits,
  defaultHostLimits,
  localPageStore,
  nodeAppsHost,
  makeDoorbell,
  losingUnlinkRingsForTest,
  type Doorbell,
  type PagesAccess,
  makeNewFormatAccounts,
  onePersonHost,
  localVersionStore,
  VersionStore,
  withAppsHost,
  type SourceBlob,
  memoryPublicRateLimit,
} from "@executor-js/apps-host";
import { migrateAppsHost } from "@executor-js/apps-host/storage-migrations";
import {
  defaultPublicRateLimits,
  MemberListLimitsJson,
} from "@executor-js/apps-host/contracts/limits";
import {
  hostPageBuilder,
  refuseUnsandboxedInReleasedBuild,
} from "@executor-js/apps-host/development-page-builder";
import { grantPins, restrictMcpBackend } from "@executor-js/mcp-auth";
import type { Grant } from "@executor-js/mcp-auth";
import type { McpBackend } from "@executor-js/mcp";
import { AppId, type Executor, type ExecutorDatabase } from "@executor-js/sdk/core";
import { Config, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from "effect";
import {
  connectForApp,
  connectionKey,
  connectionTokenValid,
  connectionUrl,
} from "./account-connections.ts";
import { urlPolicyConfig } from "@executor-js/utils/url-policy";
import type { SqlClient } from "effect/sql";
import type { ServerConfig } from "../contracts/config.ts";
import { appFromHost, appOrigin, appSessionCookie } from "../contracts/app-ui.ts";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { appRequest } from "./app-auth.ts";
import {
  localBearer,
  localCredential,
  localRequest,
  sessionCookie,
  type LocalAuth,
} from "./auth.ts";
import { UiUnauthorized } from "apps/ui/contracts";

const builderOnFirstBuild = <R>(
  make: (apps: Readonly<Record<string, string>>) => Layer.Layer<PageBuilder, never, R>,
) =>
  Layer.effect(
    PageBuilder,
    Effect.gen(function* () {
      const services = yield* Effect.context<R | FileSystem.FileSystem | Path.Path>();
      const ready = yield* Ref.make(Option.none<PageBuilder["Service"]>());
      const builder = Effect.flatMap(Ref.get(ready), (kept) =>
        Option.isSome(kept)
          ? Effect.succeed(kept.value)
          : appsPackage.pipe(
              Effect.mapError(
                (cause) =>
                  new PageBuildFailed({
                    stage: "install",
                    message: `The apps package could not be read for the page build: ${String(cause)}`,
                  }),
              ),
              Effect.flatMap((apps) =>
                Effect.service(PageBuilder).pipe(Effect.provide(make(apps))),
              ),
              Effect.tap((made) => Ref.set(ready, Option.some(made))),
              Effect.provideContext(services),
            ),
      );
      return PageBuilder.of({
        build: (source) => Effect.flatMap(builder, (built) => built.build(source)),
      });
    }),
  );

export const localOperator = {
  user: { id: "local", name: "Local operator" },
  organization: { id: "local" },
};

export const localNewFormatAccounts = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const environment = yield* Config.String("EXECUTOR_ENVIRONMENT").pipe(Config.option);
    const dropRings =
      Option.getOrUndefined(environment) === "e2e"
        ? Option.getOrUndefined(
            yield* Config.Int("EXECUTOR_TEST_APPS_HOST_DROP_RINGS").pipe(Config.option),
          )
        : undefined;
    const dropUnlinkRings =
      Option.getOrUndefined(environment) === "e2e"
        ? Option.getOrUndefined(
            yield* Config.Int("EXECUTOR_TEST_APPS_HOST_DROP_UNLINK_RINGS").pipe(Config.option),
          )
        : undefined;
    const made = makeDoorbell();
    const bell =
      dropUnlinkRings === undefined ? made : losingUnlinkRingsForTest(made, sql, dropUnlinkRings);
    let dropped = 0;
    const doorbell: Doorbell =
      dropRings === undefined
        ? bell
        : {
            ...bell,
            ring: (app, events) =>
              Effect.suspend(() => {
                if (dropped >= dropRings) return bell.ring(app, events);
                dropped += 1;
                return Effect.void;
              }),
          };
    const links = yield* makeNewFormatAccounts({
      sql,
      doorbell,
      subject: Effect.succeed(localOperator.user.id),
      authorize: () => Effect.void,
    });
    return { links, doorbell };
  });

export type LocalNewFormatAccounts = Effect.Success<ReturnType<typeof localNewFormatAccounts>>;

export const localPagesAccess =
  (config: ServerConfig, auth: LocalAuth): PagesAccess =>
  (asked) =>
    Effect.gen(function* () {
      const operator = {
        userId: localOperator.user.id,
        seesEveryMember: true,
        usableAccounts: (accounts: ReadonlyArray<string>) => Effect.succeed(new Set(accounts)),
      };
      if (asked.action === "connections.return") return operator;
      const request = yield* localRequest(config.port, config.browserOrigin);
      const bearer = localBearer(config, request.headers.authorization);
      const session = yield* auth.valid(request.cookies[sessionCookie(config)]);
      if (!bearer && !session) return yield* Effect.fail("unauthorized" as const);
      return operator;
    });

export const localAppsHostCalls = <G extends Error>(current: Effect.Effect<Grant, G>) => ({
  restrict: (backend: McpBackend<Error>) => restrictMcpBackend(backend, current),
  caller: Effect.succeed(localOperator),
  pins: (app: string) => Effect.map(current, (grant) => grantPins(grant, AppId.make(app))),
});

export const withLocalAppsHost =
  (
    sql: SqlClient.SqlClient,
    storage: ExecutorDatabase,
    directory: string,
    config: ServerConfig,
    newFormat: LocalNewFormatAccounts,
    sourceBlob: SourceBlob,
  ) =>
  (executor: Executor) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const registry = yield* Config.String("EXECUTOR_NPM_REGISTRY").pipe(Config.option);
      const environment = yield* Config.String("EXECUTOR_ENVIRONMENT").pipe(Config.option);
      const failActivationWrite =
        Option.getOrUndefined(environment) === "e2e"
          ? Option.getOrUndefined(
              yield* Config.Int("EXECUTOR_TEST_APPS_HOST_FAIL_ACTIVATION_WRITE").pipe(
                Config.option,
              ),
            )
          : undefined;
      const testLimit = (name: string) =>
        Option.getOrUndefined(environment) === "e2e"
          ? Config.Int(name).pipe(Config.option, Effect.map(Option.getOrUndefined))
          : Effect.succeed(undefined);
      const failActivationWriteForMs = yield* testLimit(
        "EXECUTOR_TEST_APPS_HOST_FAIL_ACTIVATION_WRITE_MS",
      );
      const writeBytes = yield* testLimit("EXECUTOR_TEST_APPS_HOST_FILE_WRITE_BYTES");
      const appBytes = yield* testLimit("EXECUTOR_TEST_APPS_HOST_FILE_APP_BYTES");
      const refreshEveryMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_REFRESH_EVERY_MS");
      const deploysPerHour = yield* testLimit("EXECUTOR_TEST_APPS_HOST_DEPLOYS_PER_HOUR");
      const storeGraceMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_STORE_GRACE_MS");
      const hookRetryMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_HOOK_RETRY_MS");
      const recheckAfterMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_RECHECK_AFTER_MS");
      const overdueMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_OVERDUE_MS");
      const eventsDueHoldMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_EVENTS_DUE_HOLD_MS");
      const publicWrites = yield* testLimit("EXECUTOR_TEST_APPS_HOST_PUBLIC_WRITES_PER_MINUTE");
      const key = yield* connectionKey(config, globalThis.crypto);
      const dashboard = config.browserOrigin ?? `http://localhost:${config.port}`;
      const wakesPerHour = yield* testLimit("EXECUTOR_TEST_APPS_HOST_WAKES_PER_HOUR");
      const wakeSpacingMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_WAKE_SPACING_MS");
      const loadedApps = yield* testLimit("EXECUTOR_TEST_APPS_HOST_LOADED_APPS");
      const startsAtOnce = yield* testLimit("EXECUTOR_TEST_APPS_HOST_STARTS_AT_ONCE");
      const firstResponseMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_FIRST_RESPONSE_MS");
      const firstResponseCeilingMs = yield* testLimit(
        "EXECUTOR_TEST_APPS_HOST_FIRST_RESPONSE_CEILING_MS",
      );
      const databaseBytes = yield* testLimit("EXECUTOR_TEST_APPS_HOST_DATABASE_BYTES");
      const recordsBytes = yield* testLimit("EXECUTOR_TEST_APPS_HOST_RECORDS_BYTES");
      const idleGapMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS");
      const idleHoldMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS");
      const failedTouchesForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_FAILED_TOUCHES");
      const answersLostForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_ANSWERS_LOST");
      const answersEmptiedForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_ANSWERS_EMPTIED");
      const closesLostForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_CLOSES_LOST");
      const abortCallForTest =
        Option.getOrUndefined(environment) === "e2e"
          ? Option.getOrUndefined(
              yield* Config.Literals(
                [
                  "before-begin",
                  "after-begin",
                  "listing-before-begin",
                  "request-before-begin",
                  "request-after-answer",
                ],
                "EXECUTOR_TEST_APPS_HOST_ABORT_CALL",
              ).pipe(Config.option),
            )
          : undefined;
      const abortCallTimesForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_ABORT_CALL_TIMES");
      const wrongAppBuildForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_WRONG_APP_BUILD");
      const newIsolateAfterStopForTest = yield* testLimit(
        "EXECUTOR_TEST_APPS_HOST_NEW_ISOLATE_AFTER_STOP",
      );
      const deployPauseForTestMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS");
      const recordPauseForTestMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_RECORD_PAUSE_MS");
      const resendPauseForTestMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_RESEND_PAUSE_MS");
      const deployAnswerLostForTest = yield* testLimit(
        "EXECUTOR_TEST_APPS_HOST_DEPLOY_ANSWER_LOST",
      );
      const deployRejectedForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_DEPLOY_REJECTED");
      const alarmDuringCallsForTestMs = yield* testLimit(
        "EXECUTOR_TEST_APPS_HOST_ALARM_DURING_CALLS_MS",
      );
      const settleFailingForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_SETTLE_FAILING");
      const removalMarkFailingForTest = yield* testLimit(
        "EXECUTOR_TEST_APPS_HOST_REMOVAL_MARK_FAILING",
      );
      const admittedFailingForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_ADMITTED_FAILING");
      const databaseFullForTestMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_DATABASE_FULL_MS");
      const settleLateForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_SETTLE_LATE");
      const wakeLateForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_WAKE_LATE");
      const ingestFailingForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_INGEST_FAILING");
      const beginFailingForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_BEGIN_FAILING");
      const recordPrunedForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_RECORD_PRUNED");
      const eventsRefusedForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_EVENTS_REFUSED");
      const eventsRetryForTestMs = yield* testLimit("EXECUTOR_TEST_APPS_HOST_EVENTS_RETRY_MS");
      const eventsDroppedForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_EVENTS_DROPPED");
      const eventsRefusedOnFirstBuildForTest = yield* testLimit(
        "EXECUTOR_TEST_APPS_HOST_EVENTS_REFUSED_ON_FIRST_BUILD",
      );
      const cleanupFailingForTest = yield* testLimit("EXECUTOR_TEST_APPS_HOST_CLEANUP_FAILING");
      const alarmWritesFailingForTestMs = yield* testLimit(
        "EXECUTOR_TEST_APPS_HOST_ALARM_WRITES_FAILING_MS",
      );
      const shippedVendorForTest =
        Option.getOrUndefined(environment) === "e2e"
          ? Option.getOrUndefined(
              yield* Config.String("EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR").pipe(Config.option),
            )
          : undefined;
      const unreachableForTest =
        Option.getOrUndefined(environment) === "e2e"
          ? yield* Config.Boolean("EXECUTOR_TEST_APPS_HOST_UNREACHABLE").pipe(
              Config.withDefault(false),
            )
          : false;
      const e2e = Option.getOrUndefined(environment) === "e2e";
      const failLookupsForTest = e2e
        ? yield* Config.Boolean("EXECUTOR_TEST_APPS_HOST_FAIL_LOOKUPS").pipe(
            Config.withDefault(false),
          )
        : false;
      const restartSweepDelayForTest = e2e
        ? Option.getOrUndefined(
            yield* Config.Duration("EXECUTOR_TEST_APPS_HOST_RESTART_SWEEP_DELAY").pipe(
              Config.option,
            ),
          )
        : undefined;
      const memberListLimits = e2e
        ? Option.getOrUndefined(
            yield* Config.schema(
              MemberListLimitsJson,
              "EXECUTOR_TEST_APPS_HOST_MEMBER_LIST_LIMITS",
            ).pipe(Config.option),
          )
        : undefined;
      const memberRefreshPauseForTest = e2e
        ? Option.getOrUndefined(
            yield* Config.Duration("EXECUTOR_TEST_APPS_HOST_MEMBER_REFRESH_PAUSE").pipe(
              Config.option,
            ),
          )
        : undefined;
      const memberStorePauseForTest = e2e
        ? Option.getOrUndefined(
            yield* Config.Duration("EXECUTOR_TEST_APPS_HOST_MEMBER_STORE_PAUSE").pipe(
              Config.option,
            ),
          )
        : undefined;
      const memberRefreshEveryMs = e2e
        ? Option.getOrUndefined(
            yield* Config.Int("EXECUTOR_TEST_APPS_HOST_MEMBER_REFRESH_MS").pipe(Config.option),
          )
        : undefined;
      const pageModeForTest = e2e
        ? Option.getOrUndefined(
            yield* Config.schema(
              Schema.Literals(["files", "surface", "surface-then-files"]),
              "EXECUTOR_TEST_APPS_HOST_PAGE_MODE",
            ).pipe(Config.option),
          )
        : undefined;
      const buildIdForTest = e2e
        ? Option.getOrUndefined(
            yield* Config.String("EXECUTOR_TEST_APPS_HOST_BUILD_ID").pipe(Config.option),
          )
        : undefined;
      const namedLoaderForTest = e2e
        ? yield* Config.Boolean("EXECUTOR_TEST_APPS_HOST_NAMED_LOADER").pipe(
            Config.withDefault(false),
          )
        : false;
      const privateFetch = e2e
        ? yield* Config.Boolean("EXECUTOR_TEST_APPS_HOST_PRIVATE_FETCH").pipe(
            Config.withDefault(true),
          )
        : true;
      const { allowedHttpOrigins: allowedOrigins } = yield* urlPolicyConfig;
      const pageBuilds =
        Option.getOrUndefined(environment) === "e2e"
          ? Option.getOrUndefined(
              yield* Config.Literals(
                ["none", "sandboxed"] as const,
                "EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS",
              ).pipe(Config.option),
            )
          : undefined;
      const buildMemoryMb = yield* testLimit("EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_MEMORY_MB");
      const buildSeconds = yield* testLimit("EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_SECONDS");
      const installMb = yield* testLimit("EXECUTOR_TEST_APPS_HOST_PAGE_INSTALL_MB");
      const sweepSelfTestForTest =
        Option.getOrUndefined(environment) === "e2e"
          ? Option.getOrUndefined(
              yield* Config.Literals(
                ["refuse"] as const,
                "EXECUTOR_TEST_APPS_HOST_PAGE_SWEEP",
              ).pipe(Config.option),
            )
          : undefined;
      const pageBuild = {
        ...(buildMemoryMb === undefined ? {} : { memoryBytes: buildMemoryMb * 1024 ** 2 }),
        ...(buildSeconds === undefined ? {} : { buildTimeout: `${buildSeconds} seconds` as const }),
        ...(installMb === undefined ? {} : { installBytes: installMb * 1_000_000 }),
        ...(sweepSelfTestForTest === undefined ? {} : { sweepSelfTestForTest }),
        directory: path.join(directory, "apps-host", "page-build"),
        registry: Option.getOrUndefined(registry),
      };
      if (pageBuilds === undefined) yield* refuseUnsandboxedInReleasedBuild;
      const pages = yield* Effect.all({
        store: Effect.service(PageStore),
        builder: Effect.service(PageBuilder),
        versions: Effect.service(VersionStore),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            localPageStore(path.join(directory, "apps-host", "pages")),
            localVersionStore(path.join(directory, "apps-host", "versions")),
            pageBuilds === "none"
              ? noPageBuilder
              : builderOnFirstBuild((apps) =>
                  pageBuilds === "sandboxed"
                    ? sandboxedPageBuilder({
                        ...pageBuild,
                        appsPackage: apps,
                        buildsAsDeployer: true,
                      })
                    : hostPageBuilder({ ...pageBuild, appsPackage: apps }),
                ),
          ),
        ),
      );
      const hostLimits = {
        wakesPerHour: wakesPerHour ?? defaultHostLimits.wakesPerHour,
        wakeSpacingMs: wakeSpacingMs ?? defaultHostLimits.wakeSpacingMs,
        loadedApps: loadedApps ?? defaultHostLimits.loadedApps,
        startsAtOnce: startsAtOnce ?? defaultHostLimits.startsAtOnce,
        firstResponseMs: firstResponseMs ?? defaultHostLimits.firstResponseMs,
        firstResponseCeilingMs: firstResponseCeilingMs ?? defaultHostLimits.firstResponseCeilingMs,
        databaseBytes: databaseBytes ?? defaultHostLimits.databaseBytes,
        recordsBytes: recordsBytes ?? defaultHostLimits.recordsBytes,
        idleGapMs: idleGapMs ?? defaultHostLimits.idleGapMs,
        idleHoldMs: idleHoldMs ?? defaultHostLimits.idleHoldMs,
      };
      return yield* withAppsHost({
        migrate: migrateAppsHost,
        markdown: markdownRefusals,
        start: nodeAppsHost({
          directory: path.join(directory, "apps-host"),
          npmRegistry: Option.getOrUndefined(registry),
          fileLimits: {
            writeBytes: writeBytes ?? defaultFileLimits.writeBytes,
            appBytes: appBytes ?? defaultFileLimits.appBytes,
          },
          egress: { allowPrivateAppFetch: privateFetch, allowedOrigins },
          unreachableForTest,
          failedTouchesForTest,
          answersLostForTest,
          answersEmptiedForTest,
          closesLostForTest,
          abortCallForTest,
          ...(abortCallTimesForTest === undefined ? {} : { abortCallTimesForTest }),
          ...(newIsolateAfterStopForTest === undefined ? {} : { newIsolateAfterStopForTest }),
          ...(wrongAppBuildForTest === undefined ? {} : { wrongAppBuildForTest }),
          deployPauseForTestMs,
          deployAnswerLostForTest,
          deployRejectedForTest,
          alarmDuringCallsForTestMs,
          alarmWritesFailingForTestMs,
          settleFailingForTest,
          removalMarkFailingForTest,
          admittedFailingForTest,
          databaseFullForTestMs,
          settleLateForTest,
          wakeLateForTest,
          ingestFailingForTest,
          beginFailingForTest,
          recordPrunedForTest,
          eventsRefusedForTest,
          eventsRetryForTestMs,
          eventsDroppedForTest,
          eventsRefusedOnFirstBuildForTest,
          cleanupFailingForTest,
          ...(shippedVendorForTest === undefined ? {} : { shippedVendor: shippedVendorForTest }),
          ...(namedLoaderForTest ? { loader: "named" as const } : {}),
          ...(pageModeForTest === undefined ? {} : { pageMode: pageModeForTest }),
        }),
        sql,
        toolSearch: storage.toolSearch,
        appUrl: (app) => Effect.succeed(appOrigin(app.id, config.port)),
        identity: () => localOperator,
        accounts: {
          ...(hookRetryMs === undefined ? {} : { hookRetryAfterMs: [hookRetryMs] }),
          ...(recheckAfterMs === undefined ? {} : { recheckAfterForTestMs: recheckAfterMs }),
          ...(eventsDueHoldMs === undefined
            ? {}
            : { holdFirstEventsDueForTestMs: eventsDueHoldMs }),
          ...(overdueMs === undefined
            ? {}
            : { overdue: { everyMs: overdueMs, afterMs: overdueMs } }),
          encryptionKey: config.encryptionKey,
          members: onePersonHost,
          mayUse: (_app, user) => Effect.succeed(user === localOperator.user.id),
          doorbell: newFormat.doorbell,
          hostPolicy: { allowLoopbackHttp: config.urlPolicy.allowLoopbackHttp },
          startConnection: ({ app, requirement, scope }) =>
            Effect.gen(function* () {
              const connection = yield* connectForApp(executor, undefined, {
                target: { app: app.id, requirement, scope },
              });
              const url = yield* connectionUrl(globalThis.crypto, key, connection.id, dashboard);
              return { connection: connection.id, url: url.href };
            }),
          mayManage: () => Effect.succeed(true),
          connectionToken: (connection, token) =>
            connectionTokenValid(globalThis.crypto, key, connection, token),
          links: newFormat.links,
          accountsUrl: (app) =>
            Effect.succeed(new URL(`/apps/${encodeURIComponent(app)}`, dashboard).href),
          accountsPages: () =>
            Effect.succeed((app) => new URL(`/apps/${encodeURIComponent(app)}`, dashboard).href),
        },
        failActivationWrite,
        failActivationWriteForMs,
        ...(recordPauseForTestMs === undefined ? {} : { recordPauseForTestMs }),
        ...(resendPauseForTestMs === undefined ? {} : { resendPauseForTestMs }),
        failLookupsForTest,
        restartSweepDelayForTest,
        buildIdForTest,
        memberListLimits,
        memberRefreshEveryMs,
        memberStorePauseForTest,
        memberRefreshPauseForTest,
        refreshEveryMs,
        pages: {
          ...pages,
          sourceBlob,
          rateLimit: memoryPublicRateLimit(
            publicWrites === undefined
              ? {}
              : {
                  limits: {
                    ...defaultPublicRateLimits,
                    writesPerMinute: publicWrites,
                    requestsPerMinute: Math.max(
                      defaultPublicRateLimits.requestsPerMinute,
                      publicWrites,
                    ),
                  },
                },
          ),
        },
        hostLimits,
        ...(deploysPerHour === undefined
          ? {}
          : { deployLimits: { perOrganizationPerHour: deploysPerHour } }),
        ...(storeGraceMs === undefined ? {} : { storeGraceMs }),
      })(executor);
    });

export const localAppAddress = (
  executor: Executor,
  auth: LocalAuth,
  config: ServerConfig,
  beginSignIn: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    unknown,
    HttpServerRequest.HttpServerRequest
  >,
) =>
  appsHostForwarder(executor, {
    app: Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
      appFromHost(request.headers.host, config.port),
    ),
    versioned: versionedInToday(executor, e2eRequestHeader(TODAY_READ_FAILS_FOR_TEST)),
    platformCredential: (authorization) => {
      const [scheme = "", value = ""] = authorization.split(/\s+/u, 2);
      if (scheme.toLowerCase() !== "basic") return localCredential(config, value || scheme);
      const decoded = Buffer.from(value, "base64").toString("utf8");
      return (
        localCredential(config, decoded) ||
        localCredential(config, decoded.slice(decoded.indexOf(":") + 1))
      );
    },
    reserved: (pathname) => pathname.startsWith("/_executor/"),
    check: appRequest(config.port).pipe(
      Effect.asVoid,
      Effect.mapError((failure) => HttpServerResponse.jsonUnsafe(failure, { status: 403 })),
    ),
    caller: Effect.gen(function* () {
      const { target, request } = yield* appRequest(config.port);
      const signedIn = yield* auth.validApp(
        { app: target.app, origin: appOrigin(target.app, config.port) },
        request.cookies[appSessionCookie(config.port)],
      );
      return signedIn ? localOperator : undefined;
    }).pipe(Effect.mapError(() => HttpServerResponse.empty({ status: 403 }))),
    signIn: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const navigation =
        request.headers["sec-fetch-mode"] === "navigate" ||
        request.headers.accept?.includes("text/html") === true;
      if (request.method === "GET" && navigation)
        return yield* beginSignIn.pipe(
          Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 403 })),
        );
      return HttpServerResponse.jsonUnsafe(new UiUnauthorized(), { status: 401 });
    }),
    respond: (response) =>
      response.pipe(
        HttpServerResponse.setHeader("cache-control", "no-store"),
        HttpServerResponse.setHeader("referrer-policy", "same-origin"),
      ),
  });
