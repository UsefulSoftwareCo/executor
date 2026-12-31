import { markdownRefusals } from "@executor-js/sdk/markdown";
import {
  appHostHandlers,
  appRecordsHandlers,
  appsHostBackend,
  appsHostNativeApps,
  appsHostDashboard,
  appsHostForwarder,
  appsHostUiIcon,
  appsHostUiPages,
  appsHostMembers,
  appsHostPages,
  makeDoorbell,
  makeNewFormatAccounts,
  withAppsHost,
  type AppsHost,
  type AppsHostOptions,
  type AppsHostPages,
  type HostStart,
  type SourceBlob,
  accountConnectValid,
  derivedAccountConnectKey,
  signAccountConnect,
  withAccountConnectToken,
  viewAsExecutor,
} from "@executor-js/apps-host/portable";
import { migrateAppsHost } from "@executor-js/apps-host/storage-migrations";
import {
  AppId,
  CurrentActor,
  OwnerId,
  eventRelayUrl,
  requestRejections,
  type App,
  type Executor,
  type ExecutorDatabase,
  type VersionId,
} from "@executor-js/sdk/core";
import { OrganizationSlug } from "@executor-js/hosted-server/organization";
import {
  CurrentAppAddressReadForOneRequest,
  appAddresses,
  type AppAddressRead,
  type HostedAppsHostUi,
  type hostedAppUi,
} from "@executor-js/hosted-server/app-ui";
import {
  HostedAppsHostApi,
  hostedAppHostAccess,
  hostedOrganizationRequests,
  hostedRecordsReaders,
} from "@executor-js/hosted-server/apps-host";
import { HostedRecordsApi } from "@executor-js/apps-host/contracts/records-api";
import { CurrentOrganization } from "@executor-js/hosted-server/organization";
import { AppHostApi } from "@executor-js/apps-host/contracts/app-host-api";
import { HttpApiBuilder, type HttpApi, type HttpApiGroup } from "effect/http-api";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { authSettings, type McpBackendExtender } from "@executor-js/hosted-server";
import {
  auditedPageLinks,
  hostedAppsHostAccountRules,
  hostedAppsHostPagesAccess,
} from "@executor-js/hosted-server/apps-host-accounts";
import { SessionAuthentication } from "@executor-js/hosted-server/auth";
import { urlPolicyConfig } from "@executor-js/utils/url-policy";
import { Config, Context, Effect, Layer, Option, Redacted, Ref, Schema, type Scope } from "effect";
import { SqlClient } from "effect/sql";
import { allowPrivateAppFetch, appUiBaseUrl } from "../contracts/config.ts";

const organizationOf = (owner: string) =>
  owner.startsWith("organization:") ? owner.slice("organization:".length) : owner;

export interface SelfHostAppsPlatform {
  readonly start: (control: HostStart) => Effect.Effect<AppsHost, unknown, Scope.Scope>;
  readonly pages: AppsHostPages;
}

type SelfHostAccounts = (executor: Executor) => NonNullable<AppsHostOptions["accounts"]>;

export const withSelfHostAppsHost =
  (
    sql: SqlClient.SqlClient,
    storage: Pick<ExecutorDatabase, "toolSearch">,
    addresses: ReturnType<typeof appAddresses>,
    platform: SelfHostAppsPlatform,
    sourceBlob: SourceBlob,
    accounts: SelfHostAccounts,
  ) =>
  (executor: Executor) =>
    Effect.gen(function* () {
      const appUrl = (app: App) =>
        Effect.gen(function* () {
          const rows = yield* sql<{
            readonly slug: string;
          }>`select slug from organization where id = ${organizationOf(app.owner)}`;
          const slug = yield* Schema.decodeUnknownEffect(OrganizationSlug)(rows[0]?.slug);
          return yield* addresses.origin(app, slug);
        }).pipe(Effect.orElseSucceed(() => addresses.dashboardOrigin));
      return yield* withAppsHost({
        migrate: migrateAppsHost,
        markdown: markdownRefusals,
        start: platform.start,
        sql,
        toolSearch: storage.toolSearch,
        appUrl,
        identity: (owner) => ({
          user: { id: "executor" },
          organization: { id: organizationOf(owner) },
        }),
        accounts: accounts(executor),
        pages: { ...platform.pages, sourceBlob },
      })(executor);
    });

export const selfHostAppsHost =
  <E, R>(platform: Effect.Effect<SelfHostAppsPlatform, E, R>) =>
  (storage: Pick<ExecutorDatabase, "toolSearch">, repositories: { readonly blob: SourceBlob }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const origin = (yield* authSettings).url;
      const addresses = appAddresses(origin, yield* appUiBaseUrl(origin));
      const rules = hostedAppsHostAccountRules(sql);
      const doorbell = makeDoorbell();
      const links = yield* makeNewFormatAccounts({
        sql,
        doorbell,
        subject: rules.subject,
        authorize: rules.authorizeLink,
      });
      const encryptionKey = yield* Config.Redacted("EXECUTOR_ENCRYPTION_KEY");
      const returnKey = yield* derivedAccountConnectKey(
        globalThis.crypto,
        Redacted.value(encryptionKey),
      ).pipe(Effect.orDie);
      const { allowLoopbackHttp } = yield* urlPolicyConfig;
      const privateReach = (yield* allowPrivateAppFetch) ? "all" : "listed";
      const accounts: SelfHostAccounts = (executor) => ({
        encryptionKey,
        accountsUrl: rules.appPage(addresses.dashboardOrigin),
        accountsPages: rules.appPages(addresses.dashboardOrigin),
        doorbell,
        hostPolicy: { allowLoopbackHttp, privateReach },
        startConnection: (input) =>
          rules
            .startConnection(
              Effect.succeed(executor),
              addresses.dashboardOrigin,
            )(input)
            .pipe(
              Effect.flatMap((started) =>
                Effect.map(
                  signAccountConnect(globalThis.crypto, returnKey, started.connection),
                  (token) => ({ ...started, url: withAccountConnectToken(started.url, token) }),
                ),
              ),
            ),
        mayManage: rules.mayManage,
        members: rules.members,
        mayUse: rules.mayUse,
        mayStart: rules.mayStart,
        departedLinks: rules.departedLinks,
        connectionToken: (connection, token) =>
          accountConnectValid(globalThis.crypto, returnKey, connection, token),
        links,
        pageLinkObserver: auditedPageLinks,
      });
      return {
        newFormatAccounts: links,
        memberDeparted: (executor: Executor) => (organization: string, member: string) =>
          Effect.suspend(() => {
            const members = appsHostMembers(executor);
            return members === undefined
              ? Effect.void
              : members
                  .endLinks({ owner: OwnerId.make(`organization:${organization}`), member })
                  .pipe(Effect.asVoid);
          }),
        extend: withSelfHostAppsHost(
          sql,
          storage,
          addresses,
          yield* platform,
          (code, object) => repositories.blob(code, object),
          accounts,
        ),
      };
    });

class CallerUnknown extends Schema.TaggedError<CallerUnknown>()("CallerUnknown", {}) {}

type HostedCaller = Effect.Success<Parameters<McpBackendExtender>[1]["caller"]>;

const withAccount = (sql: SqlClient.SqlClient, caller: HostedCaller) =>
  caller.user.name !== undefined && caller.user.email !== undefined
    ? Effect.succeed({
        user: { id: caller.user.id, name: caller.user.name, email: caller.user.email },
        organization: caller.organization,
        role: caller.role,
      })
    : Effect.gen(function* () {
        const rows = yield* sql<{
          readonly name: string | null;
          readonly email: string | null;
        }>`select name, email from "user" where id = ${caller.user.id}`.pipe(
          Effect.mapError(() => new CallerUnknown()),
        );
        const account = rows[0];
        return {
          user: {
            id: caller.user.id,
            ...(account?.name == null ? {} : { name: account.name }),
            ...(account?.email == null ? {} : { email: account.email }),
          },
          organization: caller.organization,
          role: caller.role,
        };
      });

const newFormatMethods = [
  "listApps",
  "listAccounts",
  "listTools",
  "searchableTools",
  "callTool",
  "listSkills",
  "bundleSkills",
  "readSkill",
  "openSkill",
  "resumeInvocation",
  "resumeLostQuestion",
  "authorizeElicitation",
  "subscribeEvent",
  "unsubscribeEvent",
] as const;

type Method = (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown>;

export const selfHostMcpExtension =
  (sql: SqlClient.SqlClient, origin: string): McpBackendExtender =>
  (backend, request) => {
    let built: Record<string, Method | undefined> | undefined;
    const gateway = Effect.suspend(() =>
      built !== undefined
        ? Effect.succeed(built)
        : Effect.gen(function* () {
            const executor = yield* request.executor;
            // external: one backend per request, so the caller's name and email are
            // read once rather than on each app operation.
            const caller = yield* Effect.cached(
              Effect.flatMap(request.caller, (caller) => withAccount(sql, caller)),
            );
            const extended = appsHostBackend(executor, backend, {
              restrict: (backend) => backend,
              admit: (app) => request.admit(AppId.make(app)),
              unversioned: (app) => request.unversioned(AppId.make(app)),
              authorizeCall: (app, tool) => request.authorizeCall(AppId.make(app), tool),
              recordCall: request.recordCall,
              recordResume: request.recordResume,
              pins: (app, forEvent) => request.pins(AppId.make(app), forEvent),
              listing: "backend",
              owner: request.owner,
              eventRelayUrl: (subscription) => eventRelayUrl(origin, subscription),
              caller,
            }) as unknown as Record<string, Method | undefined>;
            built = extended;
            return extended;
          }),
    );
    const through =
      (name: string): Method =>
      (...args) =>
        Effect.flatMap(gateway, (extended) => {
          const method = extended[name];
          return method === undefined ? Effect.void : method(...args);
        });
    return {
      ...backend,
      ...Object.fromEntries(newFormatMethods.map((name) => [name, through(name)])),
      eventDefinitions: () =>
        through("eventDefinitions")().pipe(
          Effect.map((types) => (Array.isArray(types) ? types : [])),
        ),
      describeTool: (input: {
        readonly app: AppId;
        readonly version: VersionId;
        readonly tool: string;
      }) => through("describeTool")(input).pipe(Effect.map((tool) => tool ?? undefined)),
      acceptsUnlistedTools: (app: AppId) =>
        through("acceptsUnlistedTools")(app).pipe(
          Effect.map((accepts) => accepts === true),
          Effect.orElseSucceed(() => false),
        ),
      hostPicksAccounts: (app: AppId) =>
        through("hostPicksAccounts")(app).pipe(
          Effect.map((picks) => picks === true),
          Effect.orElseSucceed(() => false),
        ),
      nativeApps: appsHostNativeApps(gateway),
    } as unknown as typeof backend;
  };

type AppAddress = ReturnType<typeof hostedAppUi>["address"];

const dashboardCaller = Effect.gen(function* () {
  const organization = yield* Effect.serviceOption(CurrentOrganization);
  const user = yield* CurrentActor;
  if (Option.isNone(organization) || user === undefined)
    return yield* Effect.die(
      new Error("A new-format app was used from the dashboard without a signed-in member."),
    );
  const caller: HostedCaller = {
    user: { id: user },
    organization: { id: organization.value.organization },
    role: organization.value.role,
  };
  const database = yield* Effect.serviceOption(GroupDatabase);
  if (Option.isNone(database)) return caller;
  return yield* database.value.pipe(
    Effect.flatMap((sql) => withAccount(sql, caller)),
    Effect.orElseSucceed(() => caller),
  );
});

const dashboardOf = (executor: Executor) =>
  appsHostDashboard(executor, { caller: dashboardCaller });

type HostedAppsHostGroups =
  typeof HostedAppsHostApi extends HttpApi.HttpApi<infer Id, infer Groups>
    ? HttpApiGroup.ToService<Id, Groups>
    : never;

export const selfHostAppAddress = {
  view: (executor: Executor) => viewAsExecutor(dashboardOf(executor).view(executor)),
  ui: (executor: Executor): HostedAppsHostUi => ({
    pages: (todays) => appsHostUiPages(executor, todays),
    icon: (todays) => appsHostUiIcon(executor, todays),
  }),
  records: (executor: Executor) =>
    HttpApiBuilder.layer(HostedRecordsApi).pipe(
      Layer.provide(appRecordsHandlers(executor, hostedRecordsReaders).hosted),
      Layer.provide(hostedOrganizationRequests.layer),
      Layer.provide(requestRejections),
    ),
  api: (executor: Executor) =>
    HttpApiBuilder.layer(HostedAppsHostApi).pipe(
      Layer.provide(
        Layer.mergeAll(
          appHostHandlers(
            Effect.succeed(dashboardOf(executor)),
            hostedAppHostAccess,
            HostedAppsHostApi as unknown as typeof AppHostApi,
          ),
        ) as unknown as Layer.Layer<HostedAppsHostGroups>,
      ),
      Layer.provide(requestRejections),
    ),
  accounts: (executor: Executor) =>
    Layer.unwrap(
      Effect.gen(function* () {
        const session = yield* SessionAuthentication;
        const sql = yield* Effect.flatten(GroupDatabase);
        return appsHostPages(executor, hostedAppsHostPagesAccess(sql, session));
      }),
    ),
  forward:
    (
      executor: Executor,
      address: AppAddress,
      services: Context.Context<never>,
      lookup: Context.Context<never>,
    ) =>
    <E, R>(today: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
      Effect.gen(function* () {
        const provided = <A, Err>(effect: Effect.Effect<A, Err, unknown>) =>
          effect.pipe(Effect.provideContext(services)) as Effect.Effect<
            A,
            Err,
            HttpServerRequest.HttpServerRequest
          >;
        const read = yield* Ref.make<AppAddressRead | undefined>(undefined);
        const versionedRead = Effect.map(Ref.get(read), (seen) =>
          seen?.app !== undefined && seen.app.activeVersion !== null ? seen : undefined,
        );
        return yield* appsHostForwarder(executor, {
          app: (
            address.read.pipe(Effect.provideContext(lookup)) as Effect.Effect<
              AppAddressRead | undefined,
              never,
              HttpServerRequest.HttpServerRequest
            >
          ).pipe(
            Effect.tap((seen) => Ref.set(read, seen)),
            Effect.map((seen) => seen?.app?.id),
          ),
          versioned: () => Effect.map(versionedRead, (seen) => seen !== undefined),
          reserved: (pathname) => pathname.startsWith("/_executor/"),
          check: provided(address.check),
          caller: provided(
            Effect.gen(function* () {
              const caller = yield* address.caller;
              if (caller === undefined) return undefined;
              return yield* Effect.flatten(GroupDatabase).pipe(
                Effect.flatMap((sql) => withAccount(sql, caller)),
                Effect.mapError(() => HttpServerResponse.empty({ status: 503 })),
              );
            }),
          ),
          signIn: provided(address.signIn),
          respond: (response) =>
            response.pipe(
              HttpServerResponse.setHeader("cache-control", "no-store"),
              HttpServerResponse.setHeader("referrer-policy", "same-origin"),
            ),
        })(
          Effect.flatMap(versionedRead, (seen) =>
            seen === undefined
              ? today
              : today.pipe(Effect.provideService(CurrentAppAddressReadForOneRequest, seen)),
          ),
        );
      }),
};
