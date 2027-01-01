import { CurrentPolicy } from "../contracts/authorization.ts";
import { permittedAppIds, permittedTargets } from "@executor-js/authorization";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { teamAppPending } from "./provisioning.ts";
import { HttpApiBuilder } from "effect/http-api";
import {
  AccountHealthReadAhead,
  ProviderNotFound,
  StorageError,
  type AppId,
  isDeployed,
  withDeploymentsRead,
} from "@executor-js/sdk/core";
import { HostedApi } from "../contracts/api.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { CurrentOrganization } from "../contracts/organization.ts";
import { CurrentUserId } from "../contracts/auth.ts";
import {
  AccessConflict,
  type AppAudience,
  type AccessRevision,
} from "../contracts/resource-access.ts";
import { accountSignIn } from "./app-account-links.ts";
import { requireGroupSharing } from "./group-sharing.ts";
import {
  policyDatabase,
  currentResourceAuthority,
  lockCurrentActor as lockActor,
  ownedAccountIds,
  requireAppAccess,
  resourceAuthorityForAppsWithLinks,
} from "./resource-policy.ts";

export const resourceDirectory = (view: "available" | "managed" = "available") =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    const { owner, organization } = yield* CurrentOrganization;
    const user = yield* CurrentUserId;
    const policy = yield* CurrentPolicy;
    const { apps, deploymentsUnread } = yield* withDeploymentsRead(
      executor.apps.list({ owner, ids: permittedAppIds(policy) }),
    );
    const appIds = apps.map((app) => app.id);
    const directory =
      appIds.length === 0
        ? {
            actor: yield* currentResourceAuthority,
            access: [],
            links: { user: [], app: [] },
          }
        : yield* resourceAuthorityForAppsWithLinks(
            organization,
            user,
            appIds as [AppId, ...AppId[]],
          );
    const { actor } = directory;
    const appPolicies = new Map(directory.access.map((access) => [access.app, access]));
    const listedApps = apps.flatMap((app) => {
      const access = appPolicies.get(app.id);
      return access !== undefined && (view === "managed" ? access.canManage : access.canUse)
        ? [{ app, access }]
        : [];
    });
    const usableApps = new Set(
      listedApps.filter(({ access }) => access.canUse).map(({ app }) => app.id),
    );
    const links = directory.links.user.filter((link) => {
      if (!usableApps.has(link.app)) return false;
      const targets = permittedTargets(policy.tools, link.app);
      return targets === undefined || targets.accounts.has(link.id);
    });
    const appLinks = directory.links.app.filter((link) => usableApps.has(link.app));
    const appEntries = listedApps.map(({ app, access }) => ({
      app,
      access,
      linkedAccounts: [
        ...new Set(links.filter((link) => link.app === app.id).map((link) => link.id)),
      ],
      appLinks: appLinks.flatMap((link) =>
        link.app === app.id
          ? [
              {
                requirement: link.requirement,
                account: link.id,
                provider: link.provider,
                label: link.label,
              },
            ]
          : [],
      ),
    }));
    const linked = new Set(links.map((link) => link.id));
    const [listedAccounts, providers] = yield* Effect.all(
      [executor.accounts.list({ owner }), executor.accounts.providers({ owner })],
      { concurrency: "unbounded" },
    );
    const accounts = listedAccounts.filter(
      (account) => policy.tools.kind === "all" || linked.has(account.id),
    );
    const checked = [
      ...new Map(
        [...links, ...appLinks].map((link) => [
          `${link.app}\u0000${link.id}`,
          { account: link.id, app: link.app },
        ]),
      ).values(),
    ];
    const [health, owned] = yield* Effect.all(
      [
        accounts.length === 0
          ? Effect.succeed([])
          : executor.accounts.listHealth({ owner, links: checked }).pipe(
              Effect.provideService(AccountHealthReadAhead, {
                apps: listedApps.map(({ app }) => app),
              }),
            ),
        ownedAccountIds(
          accounts.map((account) => account.id),
          actor,
        ),
      ],
      { concurrency: "unbounded" },
    );
    const healthByAccount = new Map(health.map((entry) => [entry.account, entry]));
    const providersById = new Map(providers.map((provider) => [provider.id, provider]));
    const accountEntries = yield* Effect.forEach(
      accounts,
      (account) =>
        Effect.gen(function* () {
          if (!owned.has(account.id)) return [];
          const provider = providersById.get(account.provider);
          if (provider === undefined)
            return yield* new ProviderNotFound({ provider: account.provider });
          const signIn = yield* accountSignIn(executor, owner, account.id);
          const checks = healthByAccount.get(account.id);
          return [
            checks === undefined
              ? { account, provider, signIn }
              : { account, provider, signIn, health: checks },
          ];
        }).pipe(Effect.catchTag("AccountNotFound", () => Effect.succeed([]))),
      { concurrency: 8 },
    );
    const pendingApp =
      policy.tools.kind === "all" && (view === "available" || actor.role !== "member")
        ? yield* teamAppPending(
            actor.organization,
            permittedAppIds(policy) === undefined
              ? apps.some((app) => app.name === "Executor")
              : (yield* executor.apps.list({ owner, name: "Executor" })).length > 0,
          ).pipe(Effect.provideService(SqlClient.SqlClient, yield* policyDatabase))
        : false;
    return {
      apps: appEntries,
      accounts: accountEntries.flat(),
      pendingApp,
      ...(deploymentsUnread && listedApps.some(({ app }) => !isDeployed(app))
        ? { deploymentsUnread: true as const }
        : {}),
    };
  });
export const shareApp = (
  app: AppId,
  audience: typeof AppAudience.Type,
  revision: typeof AccessRevision.Type,
) =>
  Effect.gen(function* () {
    const sql = yield* policyDatabase;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const actor = yield* lockActor;
        const access = yield* requireAppAccess(app, "manage");
        if (audience.kind === "private" && access.creator === null)
          return yield* new AccessConflict({ reason: "creator_unavailable" });
        if (audience.kind === "groups")
          yield* requireGroupSharing(sql, actor.organization, actor.user, audience.groups);
        const changed =
          yield* sql`update hosted_app_access set audience = ${audience.kind}, revision = gen_random_uuid()::text
      where id = ${app} and organization_id = ${actor.organization} and revision = ${revision} returning id`;
        if (changed.length !== 1) return yield* new AccessConflict({ reason: "changed" });
        yield* sql`delete from hosted_app_groups where app_id = ${app}`;
        if (audience.kind === "groups")
          for (const group of audience.groups)
            yield* sql`insert into hosted_app_groups (organization_id, app_id, group_id) values (${actor.organization}, ${app}, ${group})`;
      }),
    );
    return yield* requireAppAccess(app, "read");
  }).pipe(
    Effect.catchTags({ SqlError: () => new StorageError(), SchemaError: () => new StorageError() }),
  );
export const hostedResourceAccessHandlers = HttpApiBuilder.group(
  HostedApi,
  "resourceAccess",
  (handlers) =>
    Effect.gen(function* () {
      return handlers
        .handle("directory", ({ query }) => resourceDirectory(query.view))
        .handle("app", ({ params }) => requireAppAccess(params.app, "read"))
        .handle("shareApp", ({ params, payload }) =>
          shareApp(params.app, payload.audience, payload.revision),
        );
    }),
);
