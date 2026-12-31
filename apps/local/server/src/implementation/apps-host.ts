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
  type PagesAccess,
  type PagesPerson,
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
  hostPageBuilder,
  refuseUnsandboxedInReleasedBuild,
} from "@executor-js/apps-host/development-page-builder";
import { grantPins, restrictMcpBackend } from "@executor-js/mcp-auth";
import type { Grant } from "@executor-js/mcp-auth";
import type { McpBackend } from "@executor-js/mcp";
import { AppId, type Executor, type ExecutorDatabase } from "@executor-js/sdk/core";
import {
  commandVariablesSetting,
  parseCommandVariables,
} from "@executor-js/utils/command-environment";
import { Config, Effect, FileSystem, Layer, Option, Path, Ref } from "effect";
import {
  connectForApp,
  connectionKey,
  connectionTokenValid,
  connectionUrl,
} from "./account-connections.ts";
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
    const doorbell = makeDoorbell();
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
  (
    config: ServerConfig,
    auth: LocalAuth,
    guardedAccounts: NonNullable<PagesPerson["guardedAccounts"]>,
  ): PagesAccess =>
  (asked) =>
    Effect.gen(function* () {
      const operator = {
        userId: localOperator.user.id,
        seesEveryMember: true,
        usableAccounts: (accounts: ReadonlyArray<string>) => Effect.succeed(new Set(accounts)),
        guardedAccounts,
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
  pins: (app: string, forEvent?: { readonly event: string | null }) =>
    Effect.map(current, (grant) => grantPins(grant, AppId.make(app), forEvent)),
});

export const withLocalAppsHost =
  (
    sql: SqlClient.SqlClient,
    storage: ExecutorDatabase,
    directory: string,
    config: ServerConfig,
    newFormat: LocalNewFormatAccounts,
    sourceBlob: SourceBlob,
    commandPath: () => Promise<string | undefined>,
  ) =>
  (executor: Executor) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const registry = yield* Config.String("EXECUTOR_NPM_REGISTRY").pipe(Config.option);
      const environment = yield* Config.String("EXECUTOR_ENVIRONMENT").pipe(Config.option);
      const variables = parseCommandVariables(
        yield* Config.String(commandVariablesSetting).pipe(Config.withDefault("")),
      );
      if (variables.ignored.length > 0)
        yield* Effect.logWarning(
          `${commandVariablesSetting} takes variable names separated by commas. EXECUTOR_ variables can't be passed to commands. Entries that can't be used were ignored.`,
          { ignored: variables.ignored.length },
        );
      const key = yield* connectionKey(config, globalThis.crypto);
      const dashboard = config.browserOrigin ?? `http://localhost:${config.port}`;
      const pageBuilds =
        Option.getOrUndefined(environment) === "e2e"
          ? Option.getOrUndefined(
              yield* Config.Literals(
                ["none", "sandboxed"] as const,
                "EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS",
              ).pipe(Config.option),
            )
          : undefined;
      const pageBuild = {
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
      return yield* withAppsHost({
        migrate: migrateAppsHost,
        markdown: markdownRefusals,
        start: nodeAppsHost({
          allowProcesses: true,
          commandVariables: variables.allowed,
          commandPath,
          directory: path.join(directory, "apps-host"),
          npmRegistry: Option.getOrUndefined(registry),
          fileLimits: defaultFileLimits,
          egress: { allowPrivateAppFetch: true },
        }),
        sql,
        toolSearch: storage.toolSearch,
        appUrl: (app) => Effect.succeed(appOrigin(app.id, config.port)),
        identity: () => localOperator,
        accounts: {
          encryptionKey: config.encryptionKey,
          members: onePersonHost,
          mayUse: (_app, user) => Effect.succeed(user === localOperator.user.id),
          mayStart: () => Effect.succeed(true),
          doorbell: newFormat.doorbell,
          hostPolicy: {
            allowLoopbackHttp: config.urlPolicy.allowLoopbackHttp,
            privateReach: "all",
          },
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
        pages: {
          ...pages,
          sourceBlob,
          rateLimit: memoryPublicRateLimit(),
        },
        hostLimits: defaultHostLimits,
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
