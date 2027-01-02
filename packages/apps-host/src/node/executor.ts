import { withFormatMismatch } from "./format-mismatch.ts";
import {
  Cause,
  Clock,
  Data,
  Option,
  Duration,
  Effect,
  ErrorReporter,
  Layer,
  Redacted,
  Ref,
  Schedule,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import { SqlClient } from "effect/sql";
import {
  deployedFormats,
  NewFormatAppAccounts,
  identifyProvider,
  type AccountRequirement,
  type DeclaredAccounts,
  type ProviderDefinition,
  StorageError,
  VersionBuildFailed,
  type toolSearchIndex,
  type App,
  type AppAddress,
  AppId,
  type OwnerId,
  type Executor,
  type SourceFiles,
  DeployLimitReached,
  AppNotFound,
  AppVersionChanged,
  VersionId,
  VersionNotFound,
  sourceFiles,
  admitSourceFiles,
  DescribedAppList,
  noteDeploymentsUnread,
  AppHostUnavailable,
  BuildMemoryExceeded,
  failedBeforeSaving,
  setupHelp,
  setupHelpProblems,
  type MarkdownReader,
  PublicListingIconsHost,
  RegistryError,
  listingIconBuilds,
  sameListingCode,
  type ListingPreviewFile,
  type SourceCommit,
} from "@executor-js/sdk/core";
import type { AppDescription, CallerIdentity } from "../../../apps-next/src/contract.ts";
import {
  isNewFormat,
  makeControlPlane,
  type AppsHostPages,
  type ControlPlane,
  appRemovingMessage,
} from "./control-plane.ts";
import type { AppsHost, HostStart } from "./host-client.ts";
import { admitKeptVersion, runningKept, withKeptSource } from "./kept-source.ts";
import { setupHelpUnread } from "../contracts/deploy-texts.ts";
import { AppRemovalLate, AppsHostUnavailable } from "../contracts/errors.ts";
import { recordAs } from "@executor-js/utils/recorded-message";
import {
  defaultDeployLimits,
  type DeployLimits,
  type HostLimits,
  type MemberListLimits,
} from "../contracts/limits.ts";
import type { HostRestart } from "../contracts/host-api.ts";
import type { migrateAppsHost } from "./storage-migrations.ts";
import {
  admitDeployAttempt,
  claimFormat,
  readActive,
  readAppIcons,
  readIconBytes,
  hasDeployments,
  markRemoving,
  readPending,
  readRemoving,
  releaseFormat,
  type AppFormat,
} from "./storage.ts";
import {
  activeDescription,
  declarationOf,
  unreadableProvider,
  type Membership,
} from "./accounts.ts";
import { activeForRequest } from "./request-deployments.ts";
import { accountCapabilityParts, withRemovals } from "./account-capabilities.ts";
import { Digest, SecureRandom } from "effect/crypto";
import {
  capabilityRoute,
  withoutAccountsRoute,
  type MayStart,
  type Removals,
} from "./capabilities.ts";
import { recordAppEvents, type MayUseApp } from "./events-sink.ts";
import { iconsPath, type AppIconEntry, type IconTheme } from "./icons.ts";

const dashboardIconLimit = 8;

const dashboardIconCharacters = 32 * 1024;

interface DashboardIcon {
  readonly src: string;
  readonly theme?: IconTheme;
}

const themed = (src: string, theme: IconTheme | undefined): DashboardIcon =>
  theme === undefined ? { src } : { src, theme };
import {
  endMemberLinks,
  overdueAfterMs,
  overdueEveryMs,
  removingApp,
  ringOverdue,
  unlinkRemovedAccounts,
  type Doorbell,
} from "./account-events.ts";
import { pagesRoutes, type PageLinkObserver, type PagesLinks } from "./pages.ts";
import type { AfterAnswer } from "./refresh-line.ts";
import { relistTurnLimits } from "./relist-turns.ts";
import { makeAgentAccounts, type AgentAccounts } from "./agent-accounts.ts";
import { makeCheckSaved } from "./check-saved.ts";
import type { PagesAccess } from "../contracts/pages-access.ts";
import { hostProblems, type HostPolicy } from "./provider-hosts.ts";
import {
  makeAccountLink,
  type AccountLink,
  type ConnectionToken,
  type MayManage,
  type StartConnection,
} from "./account-link.ts";

export const AppsHostPlane: unique symbol = Symbol.for("@executor-js/apps-host/ControlPlane");

export const AppsHostAppList: typeof DescribedAppList = DescribedAppList;

export const AppsHostAccountPages: unique symbol = Symbol.for(
  "@executor-js/apps-host/AccountPages",
);

export const AppsHostAccountLink: unique symbol = Symbol.for("@executor-js/apps-host/AccountLink");

export const AppsHostMembers: unique symbol = Symbol.for("@executor-js/apps-host/Members");

export const AppsHostOverdue: unique symbol = Symbol.for("@executor-js/apps-host/Overdue");

export const AppsHostRemovals: unique symbol = Symbol.for("@executor-js/apps-host/Removals");

export const AppsHostAgentAccounts: unique symbol = Symbol.for(
  "@executor-js/apps-host/AgentAccounts",
);

export const AppsHostAddress: unique symbol = Symbol.for("@executor-js/apps-host/Address");

export type AppAddressStatus =
  | Exclude<AppAddress["status"], "failed">
  | { readonly status: "failed"; readonly reason: NonNullable<AppAddress["reason"]> };

const addressFailures: Record<NonNullable<AppAddress["reason"]>, string> = {
  too_long:
    "This app's address would be longer than a DNS name allows. Rename the app or its organization to something shorter, then deploy again.",
  certificate:
    "The certificate for this organization's app addresses could not be issued yet. Executor keeps retrying, so there is nothing to do: the status turns ready once it is issued.",
};

export interface AppsHostMemberLinks {
  readonly endLinks: (input: {
    readonly owner: OwnerId;
    readonly member: string;
    readonly app?: AppId | undefined;
  }) => Effect.Effect<number, StorageError>;
}

export const appsHostMembers = (executor: Executor): AppsHostMemberLinks | undefined =>
  (executor as Partial<WithAppsHost>)[AppsHostMembers];

export const appsHostOverdue = (
  executor: Executor,
): Effect.Effect<ReadonlyArray<string>, StorageError> | undefined =>
  (executor as Partial<WithAppsHost>)[AppsHostOverdue];

export const appsHostRemovals = (executor: Executor): Removals | undefined =>
  (executor as Partial<WithAppsHost>)[AppsHostRemovals];

export const appsHostAgentAccounts = (executor: Executor): AgentAccounts | undefined =>
  (executor as Partial<WithAppsHost>)[AppsHostAgentAccounts];

export const appsHostAccountLink = (executor: Executor) =>
  (executor as Partial<WithAppsHost>)[AppsHostAccountLink];

export type WithAppsHost = Executor & {
  readonly [AppsHostPlane]: ControlPlane;
  readonly [AppsHostRemovals]: Removals;
  readonly [AppsHostAccountPages]?: (access: PagesAccess) => ReturnType<typeof pagesRoutes>;
  readonly [AppsHostAccountLink]?: AccountLink;
  readonly [AppsHostAgentAccounts]?: AgentAccounts;
  readonly [AppsHostMembers]?: AppsHostMemberLinks;
  readonly [AppsHostOverdue]?: Effect.Effect<ReadonlyArray<string>, StorageError>;
  readonly [AppsHostAddress]: (app: App) => Effect.Effect<AppAddress>;
  readonly [AppsHostAppList]: Executor["apps"]["list"];
};

export const appListOf = (executor: Executor): Executor["apps"]["list"] =>
  (executor as Partial<WithAppsHost>)[AppsHostAppList] ?? executor.apps.list;

export const appsHostAddress = (executor: Executor) =>
  (executor as Partial<WithAppsHost>)[AppsHostAddress];

export const appsHostPages = (executor: Executor, access: PagesAccess) =>
  (executor as Partial<WithAppsHost>)[AppsHostAccountPages]?.(access) ?? Layer.empty;

export const appsHostPlane = (executor: Executor): ControlPlane | undefined =>
  (executor as Partial<WithAppsHost>)[AppsHostPlane];

const newFormatApp = (executor: Executor, app: string) => {
  const plane = appsHostPlane(executor);
  return plane === undefined
    ? Effect.succeed(false)
    : plane.active(app).pipe(
        Effect.mapError(() => new StorageError()),
        Effect.map((active) => active !== undefined),
      );
};

export const refuseNewFormatAccounts = (app: {
  readonly id: string;
  readonly accounts?: unknown;
  readonly hostDeployment?: string | undefined;
}) =>
  app.accounts === undefined && app.hostDeployment === undefined
    ? Effect.void
    : Effect.fail(new NewFormatAppAccounts({ app: app.id as AppId }));

export const refuseServedApp = (
  executor: Executor,
  app: { readonly id: string; readonly activeVersion: string | null },
) =>
  app.activeVersion !== null
    ? Effect.void
    : Effect.flatMap(
        newFormatApp(executor, app.id).pipe(
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning(
                "The app host could not be asked whether it serves an app; today's answer stands",
                { app: app.id, reason: String(error) },
              ),
              false,
            ),
          ),
        ),
        (served) =>
          served ? Effect.fail(new NewFormatAppAccounts({ app: app.id as AppId })) : Effect.void,
      );

export const orNewFormatAccounts =
  <A2, E2, R2>(executor: Executor, app: string, alternative: Effect.Effect<A2, E2, R2>) =>
  <A, E, R>(operation: Effect.Effect<A, E, R>): Effect.Effect<A | A2, E | E2, R | R2> =>
    operation.pipe(
      Effect.catch((error: E) =>
        newFormatApp(executor, app).pipe(
          Effect.orElseSucceed(() => false),
          Effect.flatMap((isNew): Effect.Effect<A2, E | E2, R2> =>
            isNew ? alternative : Effect.fail(error),
          ),
        ),
      ),
    );

export const refusingNewFormatAccounts =
  (executor: Executor, app: string) =>
  <A, E, R>(operation: Effect.Effect<A, E, R>): Effect.Effect<A, E | NewFormatAppAccounts, R> =>
    operation.pipe(
      Effect.catch((error: E) =>
        newFormatApp(executor, app).pipe(
          Effect.orElseSucceed(() => false),
          Effect.flatMap((isNew): Effect.Effect<never, E | NewFormatAppAccounts> =>
            isNew
              ? Effect.fail(new NewFormatAppAccounts({ app: app as AppId }))
              : Effect.fail(error),
          ),
        ),
      ),
    );

const withoutRecovery = (error: VersionBuildFailed) => {
  const { recovery: _, ...failed } = error;
  return new VersionBuildFailed({ ...failed, message: error.message });
};

const withoutAssurance = <E>(app: App, error: E) =>
  Schema.is(VersionBuildFailed)(error)
    ? withoutRecovery(error)
    : Schema.is(BuildMemoryExceeded)(error)
      ? new VersionBuildFailed({
          owner: app.owner,
          name: app.name,
          stage: "compile",
          reason: error.description,
          message: `${error.description} ${error.recovery.action}`,
        })
      : error;

const createdNothing = <E>(error: E, removed: boolean) =>
  Schema.is(VersionBuildFailed)(error) && error.recovery !== undefined
    ? removed
      ? new VersionBuildFailed({
          ...error,
          message: error.message,
          recovery: failedBeforeSaving(),
        })
      : withoutRecovery(error)
    : error;

const refusal = (app: Pick<App, "owner" | "name">, reason: string) =>
  new VersionBuildFailed({ owner: app.owner, name: app.name, reason, message: reason });

const formatChange = {
  toNew:
    "This app's active version is in today's app format, so a version built with apps 2 or later cannot replace it. Create a new app for the new format: changing an app's format in place is not supported yet.",
  toOld:
    "This app's active version is built with apps 2 or later, so a version in today's app format cannot replace it. Create a new app for today's format: changing an app's format in place is not supported yet.",
  copy: "Copying an app built with apps 2 or later is not supported yet.",
} as const;

class Unversioned extends Data.TaggedError("Unversioned") {}

class AppNotBeingRemoved extends Data.TaggedError("AppNotBeingRemoved")<{ readonly app: string }> {}

const unlessVersioned = (app: { readonly activeVersion: unknown }) =>
  app.activeVersion === null ? Effect.fail(new Unversioned()) : Effect.void;

const tagOf = (error: unknown) => (error as { readonly _tag?: unknown } | null)?._tag;

export type AppsHostStartup =
  | { readonly startup: "request"; readonly migrate?: undefined }
  | { readonly startup?: "process" | undefined; readonly migrate: typeof migrateAppsHost };

export type AppsHostOptions = AppsHostServing & AppsHostStartup;

interface AppsHostServing {
  readonly start: (control: HostStart) => Effect.Effect<AppsHost, unknown, Scope.Scope>;
  readonly sql: SqlClient.SqlClient;
  readonly toolSearch: Parameters<typeof toolSearchIndex>[0];
  readonly appUrl: (app: App) => Effect.Effect<string>;
  readonly addressStatus?: ((app: App) => Effect.Effect<AppAddressStatus>) | undefined;
  readonly identity: (owner: string) => CallerIdentity;
  readonly markdown: MarkdownReader;
  readonly accounts?: AppsHostAccountsOptions | undefined;
  readonly memberListLimits?: MemberListLimits | undefined;
  readonly memberRefreshEveryMs?: number | undefined;
  readonly pages?: AppsHostPages | undefined;
  readonly refreshEveryMs?: number | undefined;
  readonly hostLimits?: HostLimits | undefined;
  readonly deployLimits?: DeployLimits | undefined;
  readonly storeGraceMs?: number | undefined;
  readonly background?: ((work: Effect.Effect<void>) => Effect.Effect<void>) | undefined;
  readonly afterAnswer?: AfterAnswer | undefined;
  readonly backgroundOutlivesRequests?: boolean | undefined;
}

export interface AppsHostAccountsOptions {
  readonly encryptionKey: Redacted.Redacted<string>;
  readonly accountsUrl: (app: string) => Effect.Effect<string, StorageError>;
  readonly accountsPages: (owner: string) => Effect.Effect<(app: string) => string, StorageError>;
  readonly doorbell: Doorbell;
  readonly hostPolicy: HostPolicy;
  readonly startConnection: StartConnection;
  readonly mayManage: MayManage;
  readonly connectionToken: ConnectionToken;
  readonly links: PagesLinks;
  readonly pageLinkObserver?: PageLinkObserver | undefined;
  readonly hookRetryAfterMs?: ReadonlyArray<number> | undefined;
  readonly overdue?: { readonly everyMs: number; readonly afterMs: number } | undefined;
  readonly members: Membership;
  readonly mayUse: MayUseApp;
  readonly mayStart: MayStart;
  readonly departedLinks?:
    | ((
        owners: ReadonlyArray<string> | undefined,
      ) => Effect.Effect<
        ReadonlyArray<{ readonly owner: string; readonly member: string }>,
        StorageError
      >)
    | undefined;
  readonly owners?: ReadonlyArray<string> | undefined;
}

const accountParts = (
  accounts: AppsHostAccountsOptions,
  options: AppsHostOptions,
  executor: Executor,
) => {
  const { broker, settings, events, mayStart } = accountCapabilityParts({
    sql: options.sql,
    executor,
    encryptionKey: accounts.encryptionKey,
    accountsUrl: accounts.accountsUrl,
    hookRetryAfterMs: accounts.hookRetryAfterMs,
    overdueAfterMs: accounts.overdue?.afterMs,
    members: accounts.members,
    mayUse: accounts.mayUse,
    mayStart: accounts.mayStart,
  });
  const accountLink = makeAccountLink({
    sql: options.sql,
    executor,
    appUrl: options.appUrl,
    startConnection: accounts.startConnection,
    mayManage: accounts.mayManage,
    connectionToken: accounts.connectionToken,
    owners: accounts.owners,
  });
  return {
    options: accounts,
    broker,
    settings,
    events,
    mayStart,
    accountLink,
  };
};

const webCryptoServices = Effect.gen(function* () {
  return { random: yield* SecureRandom.SecureRandom, digest: yield* Digest.Digest };
}).pipe(Effect.provide(Layer.mergeAll(SecureRandom.layerWebCrypto, Digest.layerWebCrypto)));

const declaredAccounts = (sql: SqlClient.SqlClient, app: string) =>
  Effect.flatMap(activeDescription(sql, app), (description) => accountsOf(app, description)).pipe(
    Effect.mapError(() => new StorageError()),
  );

const accountsOf = (app: string, description: AppDescription | undefined) =>
  Effect.gen(function* () {
    if (description === undefined) return undefined;
    const crypto = yield* webCryptoServices;
    const accounts: Record<string, AccountRequirement> = {};
    for (const declaration of description.accounts) {
      const unreadable = unreadableProvider(declaration);
      if (unreadable !== undefined) {
        yield* Effect.logError("An app's account is not listed", { app, unreadable });
        continue;
      }
      const { checked, ...definition } = declaration.provider;
      const identified = yield* identifyProvider(definition as ProviderDefinition, crypto);
      accounts[declaration.name] = {
        scope: declaration.owner,
        provider: identified.id,
        definition: identified.definition,
        cardinality: "one",
        ...(checked === true ? { health: true as const } : {}),
      };
    }
    return accounts;
  }).pipe(Effect.mapError(() => new StorageError()));

const unreadableProviders = (description: AppDescription) =>
  description.accounts.flatMap((declaration) => unreadableProvider(declaration) ?? []);

const declaredSettings = (
  sql: SqlClient.SqlClient,
  app: string,
  description: AppDescription | undefined,
) =>
  Effect.gen(function* () {
    const declared = description?.settings ?? [];
    if (declared.length === 0) return [];
    const stored = yield* sql`select name from apps_host_settings where app = ${app}`.pipe(
      Effect.mapError(() => new StorageError()),
    );
    const named = new Set(stored.map((row) => String(row["name"])));
    return declared.map((setting) => ({
      name: setting.name,
      secret: setting.kind !== "text",
      set: named.has(setting.name) || setting.default !== null || setting.kind === "generated",
    }));
  });

const withDeclaredAccounts = <A extends { readonly id: string; readonly owner: string }>(
  sql: SqlClient.SqlClient,
  pages: ((owner: string) => Effect.Effect<(app: string) => string, StorageError>) | undefined,
  app: A,
  known?: { readonly description: AppDescription | undefined },
) =>
  Effect.gen(function* () {
    const accounts =
      known === undefined
        ? yield* declaredAccounts(sql, app.id)
        : yield* accountsOf(app.id, known.description);
    if (accounts === undefined) return app;
    const declared: DeclaredAccounts = {
      declared: Object.entries(accounts).map(([name, requirement]) => ({
        name,
        scope: requirement.scope,
        provider: requirement.provider,
        definition: requirement.definition,
        profile: requirement.health === true,
      })),
      url: pages === undefined ? null : (yield* pages(app.owner))(app.id),
    };
    return { ...app, accounts: declared };
  });

const accountChanges = (before: AppDescription | undefined, after: AppDescription | undefined) => {
  const slots = (description: AppDescription | undefined) =>
    new Set((description?.accounts ?? []).map(({ name, owner }) => `${name} (${owner})`));
  const was = slots(before);
  const now = slots(after);
  return {
    required: [...now].filter((entry) => !was.has(entry)).sort(),
    noLongerRequired: [...was].filter((entry) => !now.has(entry)).sort(),
  };
};

const HOST_START_LIMIT = Duration.seconds(60);

interface Narrowed {
  readonly name: string;
  readonly scope: "user" | "app";
  readonly unlinked: number;
}

export const withAppsHost = (options: AppsHostOptions) => (executor: Executor) =>
  Effect.gen(function* () {
    const perProcess = options.startup !== "request";
    if (options.startup !== "request")
      yield* options.migrate.pipe(Effect.provideService(SqlClient.SqlClient, options.sql));
    const scope = yield* Effect.scope;
    const built = yield* Effect.context<never>();
    const accounts =
      options.accounts === undefined
        ? undefined
        : accountParts(options.accounts, options, executor);
    const marked = <A, E>(work: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      work.pipe(
        Effect.provideService(SqlClient.SqlClient, options.sql),
        Effect.mapError(() => new StorageError()),
      );
    const removals: Removals = {
      begin: (app) =>
        Effect.gen(function* () {
          yield* marked(markRemoving(app));
          if (accounts !== undefined)
            yield* removingApp(options.sql, accounts.options.doorbell, app);
          return { keep: false };
        }),
      finish: (app) =>
        Effect.gen(function* () {
          const removing = (yield* plane.removing([app])).length > 0;
          if (!removing && (yield* marked(hasDeployments(app))))
            return yield* new AppNotBeingRemoved({ app });
          yield* plane.forgetPages(app);
          yield* executor.apps.remove({ app: AppId.make(app) });
          yield* plane.swept;
        }),
      late: (app, { step, failures, since: at }) => {
        const since = new Date(at).toISOString();
        const late = { app, step, failures, since };
        return Effect.andThen(
          Effect.logError("A deleted app is not cleaned up yet", late),
          ErrorReporter.report(
            Cause.fail(
              recordAs(
                new AppRemovalLate(late),
                `App ${app} is not cleaned up yet: ${failures} failed tries since ${since}, now at "${step}"`,
              ),
            ),
          ),
        );
      },
    };
    const capabilities = withRemovals(
      removals,
      accounts === undefined
        ? withoutAccountsRoute
        : capabilityRoute({
            ...accounts,
            appEvents: recordAppEvents(executor, options.sql, options.accounts!.mayUse),
          }),
    );
    const accountsPages = options.accounts?.accountsPages;
    const started = yield* Ref.make<AppsHost | undefined>(undefined);
    const starting = yield* Semaphore.make(1);
    const host = starting.withPermits(1)(
      Effect.gen(function* () {
        const running = yield* Ref.get(started);
        if (running !== undefined) return running;
        const services = perProcess ? built : yield* Effect.context<never>();
        const restarted = (restart: HostRestart, output: string) =>
          Effect.runForkWith(services)(
            Effect.gen(function* () {
              yield* Effect.logError(
                "The app host's process exited and was restarted; requests open in it were lost",
                {
                  exitCode: restart.exitCode,
                  signal: restart.signal,
                  output: output.slice(-4000),
                },
              );
              const running = yield* Ref.get(started);
              if (running === undefined) return;
              const active = yield* readActive("all").pipe(
                Effect.provideService(SqlClient.SqlClient, options.sql),
              );
              const removing = yield* readRemoving("all").pipe(
                Effect.provideService(SqlClient.SqlClient, options.sql),
              );
              yield* running.start(
                [...active.map((deployment) => deployment.app), ...removing],
                restart,
              );
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logError("The app host could not be resumed after its restart", { cause }),
              ),
            ),
          );
        const fresh = yield* options
          .start({ capabilities, hostLimits: options.hostLimits, onRestart: restarted })
          .pipe(
            Scope.provide(scope),
            Effect.setContext(services),
            Effect.mapError((cause) => new AppsHostUnavailable({ message: String(cause) })),
            Effect.timeoutOrElse({
              duration: HOST_START_LIMIT,
              orElse: () =>
                Effect.fail(
                  new AppsHostUnavailable({
                    message: `The app host did not start within ${Duration.format(HOST_START_LIMIT)}; its workerd process may not have launched. The server's log, under the source "app host", shows how far it got.`,
                  }),
                ),
            }),
          );
        yield* Ref.set(started, fresh);
        if (!perProcess) return fresh;
        const active = yield* readActive("all").pipe(
          Effect.provideService(SqlClient.SqlClient, options.sql),
          Effect.mapError((cause) => new AppsHostUnavailable({ message: String(cause) })),
        );
        const removing = yield* readRemoving("all").pipe(
          Effect.provideService(SqlClient.SqlClient, options.sql),
          Effect.mapError((cause) => new AppsHostUnavailable({ message: String(cause) })),
        );
        yield* fresh.start([...active.map((deployment) => deployment.app), ...removing]);
        return fresh;
      }),
    );
    const plane = yield* makeControlPlane({
      host,
      sql: options.sql,
      toolSearch: options.toolSearch,
      appUrl: options.appUrl,
      identity: options.identity,
      checkDescription: (description) =>
        Effect.gen(function* () {
          const unreadable = unreadableProviders(description);
          const problems =
            unreadable.length > 0 || accounts === undefined
              ? unreadable
              : hostProblems(description, accounts.options.hostPolicy);
          if (problems.length > 0) return problems.join(" ");
          const help = yield* setupHelpProblems(
            options.markdown,
            description.accounts.flatMap((declaration) => {
              const { checked: _checked, ...definition } = declaration.provider;
              return setupHelp(definition as ProviderDefinition).map((entry) => ({
                ...entry,
                where: `Requirement "${declaration.name}" (provider "${declaration.provider.name}") ${entry.where}`,
              }));
            }),
          ).pipe(
            Effect.catchTag("MarkdownUnavailable", () =>
              Effect.fail(
                new AppHostUnavailable({
                  reason: setupHelpUnread,
                }),
              ),
            ),
          );
          return help.length === 0
            ? undefined
            : `setup help must be Markdown with absolute https links and no HTML or images. ${help.map((problem) => `${problem}.`).join(" ")}`;
        }),
      pages: options.pages,
      refreshEveryMs: options.refreshEveryMs,
      hostLimits: options.hostLimits,
      background: options.background,
      afterAnswer: options.afterAnswer,
      backgroundOutlivesRequests: options.backgroundOutlivesRequests,
      relistTurns: perProcess ? relistTurnLimits : undefined,
      storeGraceMs: options.storeGraceMs,
      accountsUrl: options.accounts?.accountsUrl,
      memberListLimits: options.memberListLimits,
      memberRefreshEveryMs: options.memberRefreshEveryMs,
    });
    if (perProcess) {
      const waiting = yield* readPending("all").pipe(
        Effect.provideService(SqlClient.SqlClient, options.sql),
        Effect.orDie,
      );
      const removing = yield* plane.removing("all").pipe(Effect.orDie);
      if ((yield* plane.activeAll).length > 0 || waiting.length > 0 || removing.length > 0)
        yield* host;
      yield* plane.reconcile("all");
      if ((yield* plane.activeAll).length > 0 || waiting.length > 0) yield* plane.prune;
    }
    if (accounts !== undefined)
      yield* accounts.options.doorbell.connect(
        (app) => Effect.flatMap(host, (running) => running.events(app)),
        options.sql,
        (app, account, credential) =>
          Effect.flatMap(host, (running) => running.checkCredential(app, account, credential)),
      );
    const overdue =
      accounts === undefined
        ? undefined
        : Effect.gen(function* () {
            const owners = accounts.options.owners;
            const departed = accounts.options.departedLinks;
            if (departed !== undefined)
              yield* Effect.forEach(
                yield* departed(owners),
                (left) => endMemberLinks(options.sql, accounts.options.doorbell, left),
                { discard: true },
              );
            yield* unlinkRemovedAccounts(options.sql, accounts.options.doorbell, owners);
            return yield* ringOverdue(
              options.sql,
              accounts.options.doorbell,
              accounts.options.overdue?.afterMs ?? overdueAfterMs,
              owners,
            );
          });
    if (perProcess && overdue !== undefined)
      yield* Effect.forkIn(
        overdue.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Executor could not ring apps for overdue account events", { cause }),
          ),
          Effect.repeat(
            Schedule.spaced(Duration.millis(accounts?.options.overdue?.everyMs ?? overdueEveryMs)),
          ),
        ),
        scope,
      );
    const activated = <A extends { readonly app: { readonly id: string } }, E, R>(
      deployed: Effect.Effect<A, E, R>,
    ): Effect.Effect<A & { readonly narrowed?: ReadonlyArray<Narrowed> }, E, R> =>
      accounts === undefined
        ? deployed
        : Effect.flatMap(deployed, (result) =>
            Effect.gen(function* () {
              const narrowed = yield* accounts.broker.narrowed(result.app.id).pipe(
                Effect.map((outcome) => outcome.counts),
                Effect.catch((cause) =>
                  Effect.as(
                    Effect.logWarning("The app host could not narrow a slot to one account", {
                      app: result.app.id,
                      cause,
                    }),
                    [],
                  ),
                ),
              );
              yield* activatedAccounts(result.app);
              return { ...result, narrowed };
            }),
          );
    const activatedAccounts = (app: { readonly id: string }) =>
      accounts === undefined
        ? Effect.void
        : Effect.gen(function* () {
            yield* accounts.settings.prepare(app.id);
            const description = yield* activeDescription(options.sql, app.id);
            const target = yield* executor.apps.get({ app: app.id as App["id"] });
            yield* Effect.forEach(
              description?.accounts ?? [],
              (declaration) =>
                accounts.options.links.requirement(
                  { id: target.id, owner: target.owner },
                  declaration.name,
                ),
              { discard: true },
            );
            yield* accounts.events.deployed(app.id);
            yield* accounts.options.doorbell.ring(app.id);
          }).pipe(Effect.ignore);
    const hosted = (app: string) => Effect.map(plane.active(app), (row) => row !== undefined);
    const holds = (app: string) =>
      options.sql<{ readonly held: boolean }>`select exists (
          select 1 from apps_host_active where app = ${app}
        ) as held`.pipe(
        Effect.map((rows) => rows[0]?.held === true),
        Effect.mapError(() => new StorageError()),
      );
    const hostedOrToday = (app: string) =>
      hosted(app).pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning(
              "The app host could not be asked whether it serves an app; today's answer stands",
              { app, reason: String(error) },
            ),
            false,
          ),
        ),
      );
    const claim = (app: App, format: AppFormat) =>
      claimFormat(app.id, format).pipe(
        Effect.provideService(SqlClient.SqlClient, options.sql),
        Effect.catchTags({
          FormatTaken: (taken) =>
            Effect.fail(
              refusal(app, taken.format === "apps-host" ? formatChange.toOld : formatChange.toNew),
            ),
          AppRemoving: () => Effect.fail(refusal(app, appRemovingMessage)),
        }),
        Effect.catchIf(
          (error) => !Schema.is(VersionBuildFailed)(error),
          () => Effect.fail(new StorageError()),
        ),
      );
    const releasing =
      (app: App) =>
      <A, E, R>(deploy: Effect.Effect<A, E, R>) =>
        Effect.catch(deploy, (error) =>
          releaseFormat(app.id).pipe(
            Effect.provideService(SqlClient.SqlClient, options.sql),
            Effect.isSuccess,
            Effect.flatMap((released) =>
              Effect.fail(released ? error : withoutAssurance(app, error)),
            ),
          ),
        );
    const addressOf = (app: App) =>
      Effect.gen(function* () {
        const url = yield* options.appUrl(app);
        const status =
          options.addressStatus === undefined ? "ready" : yield* options.addressStatus(app);
        return typeof status === "string"
          ? ({ url, status } satisfies AppAddress)
          : ({
              url,
              status: "failed",
              reason: status.reason,
              message: addressFailures[status.reason],
            } satisfies AppAddress);
      });
    const answered = <R extends { readonly app: App; readonly narrowed?: ReadonlyArray<Narrowed> }>(
      before: AppDescription | undefined,
      result: R,
    ) =>
      Effect.gen(function* () {
        const description = yield* activeDescription(options.sql, result.app.id).pipe(
          Effect.mapError(() => new StorageError()),
        );
        const after = (yield* accountsOf(result.app.id, description)) ?? {};
        const was = (yield* accountsOf(result.app.id, before)) ?? {};
        const changed = Object.entries(after).flatMap(([name, requirement]) =>
          before !== undefined &&
          declarationOf(before, name)?.owner === requirement.scope &&
          was[name]?.provider !== requirement.provider
            ? [{ name, definition: requirement.definition }]
            : [],
        );
        const outgrown =
          accounts === undefined || changed.length === 0
            ? new Set<string>()
            : yield* accounts.broker.outgrown(result.app.id, result.app.owner, changed);
        return {
          ...result,
          app: {
            ...(yield* withDeclaredAccounts(options.sql, accountsPages, result.app, {
              description,
            })),
            format: deployedFormats.v2,
            ...(result.app.activeVersion === null
              ? {}
              : { hostDeployment: result.app.activeVersion }),
          },
          address: yield* addressOf(result.app),
          ...((result.narrowed ?? []).length === 0
            ? {}
            : {
                warnings: [
                  ...(("warnings" in result && Array.isArray(result.warnings)
                    ? result.warnings
                    : []) as ReadonlyArray<{ readonly code: string; readonly message: string }>),
                  ...(result.narrowed ?? []).map((entry) => ({
                    code: "AccountsNarrowed",
                    message: `${entry.name} (${entry.scope}) now holds one account ${entry.scope === "app" ? "for the app" : "per member"}: ${entry.unlinked === 1 ? "1 linked account was" : `${entry.unlinked} linked accounts were`} unlinked, keeping the most recently linked.`,
                  })),
                ],
              }),
          accountChanges: {
            ...accountChanges(before, description),
            needsReconnection: Object.entries(after)
              .filter(([name]) => outgrown.has(name))
              .map(([name, requirement]) => `${name} (${requirement.scope})`)
              .sort(),
          },
          publicPaths: description?.publicPaths ?? [],
          settings: yield* declaredSettings(options.sql, result.app.id, description),
        };
      });
    const deploysPerHour =
      options.deployLimits?.perOrganizationPerHour ?? defaultDeployLimits.perOrganizationPerHour;
    const admitDeploy = (owner: OwnerId) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const decided = yield* admitDeployAttempt(owner, now, deploysPerHour).pipe(
          Effect.provideService(SqlClient.SqlClient, options.sql),
          Effect.mapError(() => new StorageError()),
        );
        if (decided.admitted) return;
        return yield* new DeployLimitReached({
          owner,
          retryAfterSeconds: Math.max(1, Math.ceil((decided.oldestMs + 3_600_000 - now) / 1000)),
        });
      });
    const activateEarlier = (input: Parameters<Executor["apps"]["activate"]>[0]) =>
      Effect.gen(function* () {
        const app = yield* executor.apps.get({ app: input.app, owner: input.owner });
        const [deployed] = yield* options.sql<{ readonly found: boolean }>`select exists (
            select 1 from apps_host_deployments where app = ${input.app} and id = ${input.version}
          ) as found`.pipe(Effect.mapError(() => new StorageError()));
        if (deployed?.found !== true)
          return yield* new VersionNotFound({ app: input.app, version: input.version });
        const kept = options.pages?.versions;
        if (kept !== undefined) yield* admitKeptVersion(kept, input.app, input.version);
        const version =
          kept === undefined
            ? undefined
            : Option.getOrUndefined(
                yield* kept
                  .read(input.app, input.version)
                  .pipe(Effect.mapError(() => new StorageError())),
              );
        if (version === undefined)
          return yield* new VersionBuildFailed({
            owner: app.owner,
            name: app.name,
            reason: `Executor no longer keeps the source of version ${input.version}, so it cannot deploy that version again. Deploy that version's source to go back to it.`,
            message: `Executor no longer keeps the source of version ${input.version}, so it cannot deploy that version again. Deploy that version's source to go back to it.`,
          });
        if (input.expectedVersion !== undefined) {
          const current = yield* plane.active(input.app);
          if ((current?.id ?? null) !== input.expectedVersion)
            return yield* new AppVersionChanged({
              app: input.app,
              expected: input.expectedVersion,
              current: current === undefined ? null : VersionId.make(current.id),
            });
        }
        const redeployed = yield* unversionedDeploy({
          owner: app.owner,
          app: app.id,
          files: version.files,
        }).pipe(Effect.catchTags({ AppNameTaken: Effect.die, AppSlugTaken: Effect.die }));
        const listed = yield* executor.apps.get({ app: input.app, owner: input.owner });
        return {
          ...listed,
          ...(redeployed.warnings === undefined ? {} : { warnings: redeployed.warnings }),
        };
      });
    const orRemoving =
      (created: Pick<App, "id" | "owner">) =>
      <A, E, R>(work: Effect.Effect<A, E, R>) =>
        work.pipe(
          Effect.catch((error) =>
            wrapped.apps.remove({ app: created.id, owner: created.owner }).pipe(
              Effect.isSuccess,
              Effect.flatMap((removed) => Effect.fail(createdNothing(error, removed))),
            ),
          ),
        );
    const unversionedDeploy: Executor["apps"]["deploy"] = (input) =>
      Effect.gen(function* () {
        const files: SourceFiles =
          input.commit !== undefined && input.app !== undefined
            ? yield* executor.apps.revision({
                app: input.app,
                owner: input.owner,
                commit: input.commit,
              })
            : (input.files as SourceFiles);
        const target =
          input.app === undefined
            ? undefined
            : yield* executor.apps.get({ app: input.app, owner: input.owner });
        if (target !== undefined && (yield* plane.removing([target.id])).length > 0)
          return yield* refusal(target, appRemovingMessage);
        if (!isNewFormat(files)) {
          if (target === undefined) return yield* executor.apps.deploy(input);
          yield* claim(target, "today");
          return yield* executor.apps.deploy(input).pipe(releasing(target));
        }
        yield* admitSourceFiles(files);
        yield* sourceFiles(files);
        yield* admitDeploy(input.owner);
        if (target !== undefined) {
          yield* claim(target, "apps-host");
          const before = yield* activeDescription(options.sql, target.id).pipe(
            Effect.mapError(() => new StorageError()),
          );
          return yield* answered(
            before,
            yield* activated(
              plane
                .deploy({ app: target, files, commit: input.commit ?? null })
                .pipe(releasing(target)),
            ),
          );
        }
        const created = yield* executor.apps.create({
          owner: input.owner,
          name: input.name as NonNullable<typeof input.name>,
          files,
        });
        return yield* activated(plane.deploy({ app: created, files, commit: null })).pipe(
          Effect.flatMap((result) => answered(undefined, result)),
          orRemoving(created),
        );
      });
    const deploy: Executor["apps"]["deploy"] = (input) =>
      (input.app === undefined
        ? unversionedDeploy(input)
        : Effect.flatMap(executor.apps.get({ app: input.app, owner: input.owner }), (current) =>
            current.activeVersion === null
              ? unversionedDeploy(input)
              : deployVersioned({ ...input, app: current.id }),
          )
      ).pipe(
        Effect.catchTag("VersionBuildFailed", (error) =>
          Effect.flatMap(deployedFiles(input), (files) =>
            Effect.fail(files === undefined ? error : withFormatMismatch(files, error)),
          ),
        ),
      );
    const deployedFiles = (input: Parameters<Executor["apps"]["deploy"]>[0]) =>
      input.commit === undefined || input.app === undefined
        ? Effect.succeed(input.files)
        : executor.apps.revision({ app: input.app, owner: input.owner, commit: input.commit }).pipe(
            Effect.orElseSucceed(() => undefined),
            Effect.catchDefect(() => Effect.succeed(undefined)),
          );
    const deployVersioned = (input: Parameters<Executor["apps"]["deployChecked"]>[0]) =>
      executor.apps
        .deployChecked(
          input,
          (app, files): Effect.Effect<void, Unversioned | VersionBuildFailed> =>
            app.activeVersion === null
              ? Effect.fail(new Unversioned())
              : isNewFormat(files)
                ? Effect.fail(refusal(app, formatChange.toNew))
                : Effect.void,
        )
        .pipe(Effect.catchTag("Unversioned", () => unversionedDeploy(input)));
    const previewOf = (build: string) =>
      Effect.gen(function* () {
        const stored = yield* (yield* host).preview(build);
        if (Option.isNone(stored)) return undefined;
        return stored.value.files.map((file): ListingPreviewFile => ({
          path: file.path,
          bytes: Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0)),
        }));
      });
    const resolvePreview = (input: {
      readonly owner: OwnerId;
      readonly app: AppId;
      readonly commit: typeof SourceCommit.Type;
      readonly files: SourceFiles;
    }) =>
      Effect.gen(function* () {
        const exact = yield* options.sql<{ readonly build: string }>`select build
          from apps_host_deployments
          where app = ${input.app} and owner = ${input.owner} and source_commit = ${input.commit}
            and status in ('active', 'superseded')
          order by created_at desc limit 1`;
        const built = exact[0];
        if (built !== undefined) return yield* previewOf(built.build);
        const recent = yield* options.sql<{
          readonly build: string;
          readonly source_commit: string;
        }>`select build, source_commit from apps_host_deployments
          where app = ${input.app} and owner = ${input.owner} and source_commit is not null
            and status in ('active', 'superseded')
          order by created_at desc limit ${listingIconBuilds}`;
        for (const row of recent) {
          const files = yield* executor.apps
            .revision({
              owner: input.owner,
              app: input.app,
              commit: row.source_commit as typeof SourceCommit.Type,
            })
            .pipe(Effect.option);
          if (Option.isNone(files) || !sameListingCode(input.files, files.value)) continue;
          const found = yield* previewOf(row.build);
          if (found !== undefined) return found;
        }
        return undefined;
      }).pipe(
        Effect.mapError(() => new RegistryError({ reason: "storage" })),
        Effect.withSpan("apps-host.listing-preview"),
      );
    const deletingAmong = (
      apps: ReadonlyArray<App>,
      deployments: ReadonlyArray<{ readonly app: string }>,
    ) => {
      const served = new Set(deployments.map((deployment) => deployment.app));
      const unserved = apps.flatMap((app) =>
        app.activeVersion === null && !served.has(app.id) ? [app.id] : [],
      );
      return plane.removing(unserved).pipe(
        Effect.map((removing): ReadonlySet<string> => new Set(removing)),
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("The apps being deleted could not be read, so none is marked", {
              reason: String(error),
            }),
            new Set<string>(),
          ),
        ),
      );
    };
    // external: an app host from before it asked for the steps of a removal answers without a value once it has removed the app itself.
    const finishHere = (app: AppId) =>
      Effect.andThen(marked(markRemoving(app)), removals.finish(app)).pipe(
        Effect.uninterruptible,
        Effect.mapError(() => new StorageError()),
      );
    const unlessRemoving = <A, E, R>(app: AppId, work: Effect.Effect<A, E, R>) =>
      Effect.flatMap(plane.removing([app]), (removing): Effect.Effect<A, E | AppNotFound, R> =>
        removing.length > 0 ? Effect.fail(new AppNotFound({ app })) : work,
      );
    const wrapped: WithAppsHost = {
      ...executor,
      [PublicListingIconsHost]: { ...executor[PublicListingIconsHost], resolvePreview },
      publications: {
        ...executor.publications,
        publish: (input) =>
          executor.publications.publishChecked(input, () => Effect.void, { resolvePreview }),
        publishChecked: (input, beforeWrite, publishOptions) =>
          executor.publications.publishChecked(input, beforeWrite, {
            resolvePreview: publishOptions?.resolvePreview ?? resolvePreview,
          }),
      },
      [AppsHostPlane]: plane,
      [AppsHostRemovals]: removals,
      [AppsHostAddress]: addressOf,
      [AppsHostAppList]: executor.apps.list,
      ...(accounts === undefined
        ? {}
        : {
            [AppsHostAccountLink]: accounts.accountLink,
            [AppsHostAgentAccounts]: makeAgentAccounts({
              sql: options.sql,
              broker: accounts.broker,
              host,
              links: accounts.options.links,
              checkSaved: makeCheckSaved({
                sql: options.sql,
                executor,
                doorbell: accounts.options.doorbell,
              }),
            }),
            ...(overdue === undefined ? {} : { [AppsHostOverdue]: overdue }),
            [AppsHostMembers]: {
              endLinks: (input: {
                readonly owner: OwnerId;
                readonly member: string;
                readonly app?: AppId | undefined;
              }) => endMemberLinks(options.sql, accounts.options.doorbell, input),
            } satisfies AppsHostMemberLinks,
            [AppsHostAccountPages]: (access: PagesAccess) =>
              pagesRoutes({
                sql: options.sql,
                broker: accounts.broker,
                settings: accounts.settings,
                events: accounts.events,
                links: accounts.options.links,
                observer: accounts.options.pageLinkObserver,
                accountLink: accounts.accountLink,
                startConnection: accounts.options.startConnection,
                checkSaved: makeCheckSaved({
                  sql: options.sql,
                  executor,
                  doorbell: accounts.options.doorbell,
                }),
                endMemberLinks: (input) =>
                  endMemberLinks(options.sql, accounts.options.doorbell, input),
                settingsChanged: plane.settingsChanged,
                host,
                access,
                background: accounts.options.doorbell.background,
              }),
          }),
      apps: {
        ...executor.apps,
        ...withKeptSource({
          apps: executor.apps,
          running: plane.active,
          versions: options.pages?.versions,
        }),
        rename: (input) => unlessRemoving(input.app, executor.apps.rename(input)),
        commit: (input) => unlessRemoving(input.app, executor.apps.commit(input)),
        allowUpdates: (input) => unlessRemoving(input.app, executor.apps.allowUpdates(input)),
        compareSources: (input, use) =>
          executor.apps.compareSources(
            input,
            use,
            runningKept({ running: plane.active, versions: options.pages?.versions }, input.app),
          ),
        deploy,
        list: (input) =>
          Effect.flatMap(executor.apps.list(input), (apps) =>
            Effect.flatMap(
              activeForRequest(
                apps.filter((app) => app.activeVersion === null).map((app) => app.id),
                plane.activeFor,
              ).pipe(
                Effect.catch((error) =>
                  Effect.as(
                    Effect.logWarning(
                      "The app host could not be asked for the apps it serves; today's list stands",
                      { reason: String(error) },
                    ).pipe(Effect.andThen(noteDeploymentsUnread)),
                    [],
                  ),
                ),
              ),
              (deployments) =>
                Effect.flatMap(deletingAmong(apps, deployments), (deleting) => {
                  const read = new Map<string, (app: string) => string>();
                  const pages =
                    accountsPages === undefined
                      ? undefined
                      : (owner: string) => {
                          const known = read.get(owner);
                          return known !== undefined
                            ? Effect.succeed(known)
                            : Effect.tap(accountsPages(owner), (page) =>
                                Effect.sync(() => read.set(owner, page)),
                              );
                        };
                  const active = new Map(
                    deployments.map((deployment) => [deployment.app, deployment]),
                  );
                  const inlineIcons = (
                    appId: string,
                    deploymentId: string,
                    entries: ReadonlyArray<AppIconEntry>,
                  ) =>
                    Effect.gen(function* () {
                      const stored = yield* readIconBytes(
                        deploymentId,
                        entries.map((entry) => entry.hash),
                      ).pipe(
                        Effect.provideService(SqlClient.SqlClient, options.sql),
                        Effect.orElseSucceed(
                          () =>
                            new Map<
                              string,
                              { readonly mime: string; readonly bytes: Uint8Array }
                            >(),
                        ),
                      );
                      const icons: Array<DashboardIcon> = [];
                      let characters = 2;
                      for (const { hash, theme } of entries) {
                        const icon = stored.get(hash);
                        if (icon === undefined) continue;
                        let binary = "";
                        for (const byte of icon.bytes) binary += String.fromCharCode(byte);
                        const entry = themed(`data:${icon.mime};base64,${btoa(binary)}`, theme);
                        const size = JSON.stringify(entry).length + 1;
                        if (
                          icons.length >= dashboardIconLimit ||
                          characters + size > dashboardIconCharacters
                        ) {
                          yield* Effect.logWarning(
                            "A new-format app's icon is not listed for the dashboard: inlined on an http: origin it would pass today's 8 icons or 32 KiB",
                            { app: appId, hash, bytes: icon.bytes.byteLength },
                          );
                          continue;
                        }
                        characters += size;
                        icons.push(entry);
                      }
                      return icons;
                    });
                  return Effect.flatMap(
                    readAppIcons(deployments.map((deployment) => deployment.id)).pipe(
                      Effect.provideService(SqlClient.SqlClient, options.sql),
                      Effect.orElseSucceed(() => new Map<string, ReadonlyArray<AppIconEntry>>()),
                    ),
                    (appIcons) =>
                      Effect.forEach(apps, (app) => {
                        const deployment = active.get(app.id);
                        if (deployment === undefined)
                          return Effect.succeed(
                            deleting.has(app.id) ? { ...app, deleting: true as const } : app,
                          );
                        const entries = appIcons.get(deployment.id) ?? [];
                        return Effect.gen(function* () {
                          const described = yield* withDeclaredAccounts(options.sql, pages, app, {
                            description: (deployment.description ?? undefined) as
                              | AppDescription
                              | undefined,
                          });
                          const origin =
                            entries.length === 0 || options.accounts === undefined
                              ? undefined
                              : yield* options.accounts.accountsUrl(app.id).pipe(
                                  Effect.map((url) => new URL(url).origin),
                                  Effect.orElseSucceed(() => undefined),
                                );
                          const icons =
                            origin === undefined
                              ? []
                              : origin.startsWith("https://")
                                ? entries
                                    .slice(0, dashboardIconLimit)
                                    .map(({ hash, theme }) =>
                                      themed(`${origin}${iconsPath}/${hash}`, theme),
                                    )
                                : yield* inlineIcons(app.id, deployment.id, entries);
                          return {
                            ...described,
                            ...(icons.length === 0
                              ? {}
                              : { requirements: { ...described.requirements, icons } }),
                            hostDeployment: deployment.id,
                          };
                        });
                      }),
                  );
                }),
            ),
          ),
        deployReplacing: (input, accept, beforeWrite) =>
          executor.apps.deployReplacing(input, accept, beforeWrite).pipe(
            Effect.catchIf(
              (error) =>
                tagOf(error) === "AppVersionChanged" &&
                (error as { readonly current?: unknown }).current === null,
              (error) =>
                Effect.gen(function* () {
                  if (!(yield* hostedOrToday(input.app))) return yield* Effect.fail(error);
                  const app = yield* executor.apps.get({ app: input.app, owner: input.owner });
                  return yield* refusal(app, formatChange.toOld);
                }),
            ),
          ),
        copy: (input) =>
          Effect.gen(function* () {
            const from = input.from;
            const newFormatSource =
              typeof from === "string"
                ? yield* hostedOrToday(from)
                : "package" in from
                  ? isNewFormat(
                      (yield* executor.registry.snapshot({
                        name: from.package,
                        commit: from.commit,
                      })).files,
                    )
                  : isNewFormat(from.files);
            if (!newFormatSource)
              return yield* executor.apps
                .copyChecked(input, unlessVersioned)
                .pipe(Effect.catchTag("Unversioned", () => executor.apps.copy(input)));
            const id = AppId.make(`app_${crypto.randomUUID()}`);
            yield* executor.apps.copyAs({ ...input, id, save: true });
            const copied = { id, owner: input.owner };
            const saved = yield* executor.apps
              .workspace({ app: id, owner: input.owner })
              .pipe(orRemoving(copied));
            const { format, ...app } = (yield* unversionedDeploy({
              owner: input.owner,
              app: id,
              files: saved.files,
            }).pipe(orRemoving(copied))).app;
            return typeof from === "string" || "package" in from ? app : { ...app, format };
          }),
        activate: (input) =>
          executor.apps.activate(input).pipe(
            Effect.catchIf(
              (error) =>
                tagOf(error) === "AppNotDeployed" ||
                tagOf(error) === "VersionNotFound" ||
                (tagOf(error) === "AppVersionChanged" &&
                  (error as { readonly current?: unknown }).current === null),
              (error) =>
                Effect.flatMap(hostedOrToday(input.app), (isHosted) =>
                  isHosted ? activateEarlier(input) : Effect.fail(error),
                ),
            ),
          ),
        remove: (input) =>
          executor.apps
            .removeChecked(input, (app): Effect.Effect<void, Unversioned | StorageError> =>
              app.activeVersion === null
                ? Effect.fail(new Unversioned())
                : Effect.flatMap(holds(app.id), (stale) =>
                    stale ? Effect.fail(new Unversioned()) : Effect.void,
                  ),
            )
            .pipe(
              Effect.catchTag("Unversioned", () =>
                Effect.gen(function* () {
                  if (!(yield* marked(hasDeployments(input.app))))
                    return yield* executor.apps.remove(input);
                  const removed = yield* plane.remove(input.app);
                  if (removed === undefined) yield* finishHere(input.app);
                  return {
                    app: input.app,
                    ...(removed === false ? { deleting: true as const } : {}),
                  };
                }),
              ),
            ),
      },
    };
    return wrapped;
  });

export type AppView = Omit<Executor, "apps"> & {
  readonly apps: Omit<Executor["apps"], "get"> & {
    readonly get: (
      input: Parameters<Executor["apps"]["get"]>[0],
    ) => Effect.Effect<App, Effect.Error<ReturnType<Executor["apps"]["get"]>>>;
  };
};

export const viewAsExecutor = (view: AppView): Executor => view as unknown as Executor;

export const appsHostAppView = (executor: Executor): AppView => {
  const plane = appsHostPlane(executor);
  if (plane === undefined)
    throw new Error(
      "The app view was given an Executor without the app host: wrap it with withAppsHost first.",
    );
  return {
    ...executor,
    apps: {
      ...executor.apps,
      get: (input) =>
        Effect.gen(function* () {
          const app = yield* executor.apps.get(input);
          if (app.activeVersion !== null) return app;
          const listed = yield* executor.apps.list({
            ids: [app.id],
            ...(input.owner === undefined ? {} : { owner: input.owner }),
          });
          return listed.find((candidate) => candidate.id === app.id) ?? app;
        }),
    },
  };
};
