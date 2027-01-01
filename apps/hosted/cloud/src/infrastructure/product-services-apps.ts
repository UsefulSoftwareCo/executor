import {
  appsHostBackend,
  appsHostNativeApps,
  appsHostOverdue,
  appsHostRemovals,
} from "@executor-js/apps-host/portable";
import {
  HostedBackground,
  HostedExecutor,
  McpBackendExtension,
  withDeploySetupWake,
  withExecutorAnalytics,
  type McpBackendExtender,
} from "@executor-js/hosted-server";
import { appAddresses } from "@executor-js/hosted-server/app-ui";
import {
  AppId,
  NamedOrganizationsList,
  StorageError,
  eventRelayUrl,
  namedOwners,
  type MarkdownReader,
  type VersionId,
} from "@executor-js/sdk/core";
import { Digest, SecureRandom } from "effect/crypto";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";
import { Effect, Layer, Schema, Scope } from "effect";
import type { SqlClient } from "effect/sql";
import { cloudAppUiBase, cloudFlatAddresses } from "../contracts/app-ui.ts";
import { cloudEraseBrake } from "./held-texts.ts";
import { answersBeforeItEnds } from "./after-answer.ts";
import { organizationEraseChoice } from "../contracts/organization-erase.ts";
import { keepingRemovedData } from "../implementation/kept-app-removals.ts";
import { cloudAddressStatus } from "./app-domain-status-apps.ts";
import { accountCapabilitiesAnswer } from "@executor-js/apps-host/account-capabilities";
import { cloudAccountsPerExecution, cloudSettingsKey } from "./cloud-apps-accounts.ts";
import { CloudAppsCapabilities } from "./cloud-apps-capabilities.ts";
import { CloudMemberDeparted } from "./cloud-member-departure.ts";
import { CloudOverdueAccountEvents } from "./cloud-account-events-sweep.ts";
import { withCloudAppsHost, type CloudAppsHostBindings } from "./cloud-apps-host.ts";
import { CloudExecutorAccounts } from "./cloud-executor-accounts.ts";
import type { CloudRegistryFactory } from "./executor.ts";
import { cloudProductServices as todaysProductServices } from "./product-services.today.ts";
import type { AppSources } from "./source.ts";
import { cloudHosts } from "./stage.ts";
import type { AppDataSupervisor } from "./app-data.ts";

const Fetching = Schema.declare(
  (value): value is { fetch(request: Request): Promise<Response> } =>
    typeof value === "object" && value !== null && "fetch" in value,
);

const Bucket = Schema.declare(
  (value): value is CloudAppsHostBindings["STORE"] =>
    typeof value === "object" && value !== null && "get" in value && "put" in value,
);

const Secret = Schema.String;

const appsHostBindings = Effect.gen(function* () {
  const environment = yield* Cloudflare.WorkerEnvironment;
  return Effect.gen(function* () {
    return {
      APPS_HOST: yield* Schema.decodeUnknownEffect(Fetching)(environment.APPS_HOST),
      APPS_BUILDER: yield* Schema.decodeUnknownEffect(Fetching)(environment.APPS_BUILDER),
      STORE: yield* Schema.decodeUnknownEffect(Bucket)(environment.APPS_PLATFORM_STORE),
      AUTH: yield* Schema.decodeUnknownEffect(Secret)(environment.APPS_HOST_AUTH),
    } satisfies CloudAppsHostBindings;
  }).pipe(Effect.orDie);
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

export const withAccount = <
  Caller extends {
    readonly user: {
      readonly id: string;
      readonly name?: string | undefined;
      readonly email?: string | undefined;
    };
  },
>(
  sql: SqlClient.SqlClient,
  caller: Caller,
) =>
  caller.user.name !== undefined && caller.user.email !== undefined
    ? Effect.succeed({
        ...caller,
        user: { id: caller.user.id, name: caller.user.name, email: caller.user.email },
      })
    : Effect.gen(function* () {
        const rows = yield* sql<{
          readonly name: string | null;
          readonly email: string | null;
        }>`select name, email from "user" where id = ${caller.user.id}`;
        const account = rows[0];
        return {
          ...caller,
          user: {
            id: caller.user.id,
            ...(account?.name == null ? {} : { name: account.name }),
            ...(account?.email == null ? {} : { email: account.email }),
          },
        };
      });

export const mcpAppsHost = true;

export const cloudProductServices = Effect.fn(function* (
  databases: Cloudflare.DurableObject<AppDataSupervisor>,
  sources: AppSources,
  markdown: MarkdownReader,
  registry?: CloudRegistryFactory,
) {
  const environment = yield* Cloudflare.WorkerEnvironment;
  const brake = yield* cloudEraseBrake;
  if (!globalThis.__ALCHEMY_RUNTIME__ || environment.APPS_HOST === undefined)
    return yield* todaysProductServices(databases, sources, markdown, registry);
  const bindings = yield* appsHostBindings;
  const erases = yield* organizationEraseChoice.pipe(Effect.orDie);
  const base = yield* cloudAppUiBase.pipe(Effect.orDie);
  const hosts = yield* cloudHosts.pipe(Effect.orDie);
  const addresses = appAddresses(hosts.browser, base, { flat: true });
  const relayOrigin = hosts.resourceOrigins.api[0];
  const addressStatusOf = yield* cloudAddressStatus(
    environment.AppDomainCoordinator,
    base,
    yield* cloudFlatAddresses.pipe(Effect.orDie),
  );
  const settingsKey = yield* cloudSettingsKey(environment.APPS_SETTINGS_KEY);
  const { accountsFor, accountsIn } = cloudAccountsPerExecution({
    dashboardOrigin: addresses.dashboardOrigin,
    settingsKey,
    owners: namedOwners(yield* NamedOrganizationsList),
  });
  const today = yield* todaysProductServices(databases, sources, markdown, registry).pipe(
    Effect.provideService(CloudExecutorAccounts, accountsFor),
  );
  const wrapped = yield* makeExecutionMemo(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const executor = yield* today.sdk;
      const sql = yield* today.sql;
      const made = yield* accountsIn(sql);
      const background = yield* Effect.gen(function* () {
        return yield* HostedBackground;
      }).pipe(Effect.provide(today.services));
      if (background === undefined)
        return yield* Effect.die(
          new Error(
            "Cloud's product services gave the app host no background work, so a call's answered record would end with its request",
          ),
        );
      const repositories = sources(background);
      return yield* withCloudAppsHost(
        yield* bindings,
        sql,
        addresses,
        addressStatusOf(sql),
        (code, object) => repositories.blob(code, object),
        made.options(executor),
        (work) => Effect.asVoid(background(work)),
        {
          applies: answersBeforeItEnds,
          run: (work) => Effect.asVoid(today.afterAnswer(work)),
        },
        undefined,
        markdown,
      )(executor).pipe(
        Scope.provide(scope),
        Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
        Effect.mapError(() => new StorageError()),
      );
    }),
  );
  const sdk = wrapped.pipe(Effect.provide(RuntimeContext.phantom));
  const capabilities = yield* makeExecutionMemo(
    Effect.gen(function* () {
      const executor = yield* sdk;
      const sql = yield* today.sql;
      const made = yield* accountsIn(sql);
      const options = made.options(executor);
      return accountCapabilitiesAnswer({
        sql,
        executor,
        encryptionKey: settingsKey,
        accountsUrl: options.accountsUrl,
        members: options.members,
        mayUse: options.mayUse,
        mayStart: options.mayStart,
        removals: keepingRemovedData(sql, erases, brake, appsHostRemovals(executor)),
      });
    }).pipe(Effect.orDie),
  );
  const departure = yield* makeExecutionMemo(
    Effect.gen(function* () {
      const executor = yield* sdk;
      const made = yield* accountsIn(yield* today.sql);
      return made.memberDeparted(executor);
    }).pipe(Effect.orDie),
  );
  const overdue = yield* makeExecutionMemo(Effect.map(sdk, appsHostOverdue).pipe(Effect.orDie));
  const extension: McpBackendExtender = (backend, request) => {
    // external: one backend per request, so every method call shares the same gateway and
    // the caller's name and email are read once instead of on each app operation.
    let built: Record<string, Method | undefined> | undefined;
    const gateway = Effect.suspend(() =>
      built !== undefined
        ? Effect.succeed(built)
        : Effect.gen(function* () {
            const executor = yield* request.executor;
            const caller = yield* Effect.cached(
              Effect.flatMap(request.caller, (caller) =>
                Effect.flatMap(today.sql, (sql) => withAccount(sql, caller)),
              ),
            );
            const extended = appsHostBackend(executor, backend, {
              restrict: (restricted) => restricted,
              admit: (app) => request.admit(AppId.make(app)),
              unversioned: (app) => request.unversioned(AppId.make(app)),
              authorizeCall: (app, tool) => request.authorizeCall(AppId.make(app), tool),
              recordCall: request.recordCall,
              recordResume: request.recordResume,
              pins: (app, forEvent) => request.pins(AppId.make(app), forEvent),
              listing: "backend",
              owner: request.owner,
              eventRelayUrl: (subscription) => eventRelayUrl(relayOrigin, subscription),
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
  const services = Layer.mergeAll(
    today.services,
    Layer.succeed(
      HostedExecutor,
      sdk.pipe(Effect.map((executor) => withDeploySetupWake(withExecutorAnalytics(executor)))),
    ),
    Layer.succeed(McpBackendExtension, extension),
    Layer.succeed(CloudAppsCapabilities, capabilities.pipe(Effect.provide(RuntimeContext.phantom))),
    Layer.succeed(CloudMemberDeparted, departure.pipe(Effect.provide(RuntimeContext.phantom))),
    Layer.succeed(CloudOverdueAccountEvents, overdue.pipe(Effect.provide(RuntimeContext.phantom))),
  );
  return { ...today, sdk, services };
});
