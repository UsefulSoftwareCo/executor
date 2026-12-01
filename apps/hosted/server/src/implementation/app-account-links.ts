import { identityAccounts, redactAccountHealth } from "./account-identity.ts";
import { requireRequirementAccess } from "./contributed-account-policy.ts";
import { appsHostAgentAccounts, type AgentLink } from "@executor-js/apps-host/portable";
import { policyPins } from "@executor-js/mcp-auth";
import { CurrentPolicy } from "../contracts/authorization.ts";
import {
  accountNeeds,
  AccountNotFound,
  StorageError,
  StorageHost,
  type Account,
  type AccountId,
  type AccountScope,
  type App,
  AppId,
  type Executor,
  type OwnerId,
} from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedApi } from "../contracts/api.ts";
import {
  RequirementMismatch,
  type AppAccountLink,
  type AppAccountRequirement,
  type LinkedAccountSignIn,
} from "../contracts/app-accounts.ts";
import { BearerAuthentication, SessionAuthentication, CurrentUserId } from "../contracts/auth.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { OrganizationForbidden } from "../contracts/organization.ts";
import { ScheduleWakeup } from "../contracts/schedules.ts";
import { currentOwner, usableApp } from "./access.ts";
import { connectAccount, connectionUrl } from "./accounts.ts";
import { accountOAuthRedirectUri } from "./auth.ts";
import { addLink, callerLinkedAccounts, lockedChange, removeLink } from "./app-accounts.ts";
import {
  policyDatabase,
  requireAccountOwner,
  requireCurrentAppAccess,
  visibleAccounts,
} from "./resource-policy.ts";

const caller = Effect.gen(function* () {
  const user = yield* CurrentUserId;
  if (user === undefined) return yield* new OrganizationForbidden();
  return user;
});

const LinkRecord = Schema.Struct({
  requirement: Schema.NonEmptyString,
  account: Schema.String,
  createdAt: Schema.Date,
  contributed: Schema.Boolean,
  linkedBy: Schema.String,
  linkedByName: Schema.NullOr(Schema.String),
});
type LinkRecord = typeof LinkRecord.Type;
type LinkViewRecord = Pick<LinkRecord, "requirement" | "account" | "createdAt"> &
  Partial<Pick<LinkRecord, "contributed" | "linkedBy" | "linkedByName">>;

const signIn = (executor: Executor, owner: OwnerId, account: AccountId) =>
  executor.accounts
    .signIn({ owner, account })
    .pipe(
      Effect.map((state): LinkedAccountSignIn =>
        state.state === "saved"
          ? { state: "saved", reconnectAt: state.reconnectAt }
          : { state: state.state },
      ),
    );

const linkViews = (
  executor: Executor,
  owner: OwnerId,
  app: AppId,
  records: ReadonlyArray<LinkViewRecord>,
  identity: boolean,
  canRemove = identity,
) =>
  Effect.gen(function* () {
    if (records.length === 0) return [];
    const accounts = new Map(
      (yield* executor.accounts.list({ owner })).map((account) => [account.id as string, account]),
    );
    const present = records.flatMap((record) => {
      const account = accounts.get(record.account);
      return account === undefined ? [] : [{ record, account }];
    });
    const user = yield* CurrentUserId;
    const visible = yield* identityAccounts(present.map(({ account }) => account.id));
    const health = new Map(
      (yield* executor.accounts.listHealth({
        owner,
        links: present.map(({ account }) => ({ app, account: account.id })),
      })).map((entry) => [entry.account, entry]),
    );
    const views = yield* Effect.forEach(
      present,
      ({ record, account }) => {
        const checks = health.get(account.id);
        return signIn(executor, owner, account.id).pipe(
          Effect.map((state): AppAccountLink[] => [
            {
              requirement: record.requirement,
              account,
              createdAt: record.createdAt,
              signIn: state,
              ...(record.linkedBy === undefined
                ? {}
                : { linkedBy: { id: record.linkedBy, name: record.linkedByName ?? null } }),
              canRemove: canRemove || (record.contributed === true && record.linkedBy === user),
              ...(checks === undefined
                ? {}
                : {
                    health:
                      identity || (record.contributed === true && visible.has(account.id))
                        ? checks
                        : redactAccountHealth(checks),
                  }),
            },
          ]),
          Effect.catchTag("AccountNotFound", () => Effect.succeed([])),
        );
      },
      { concurrency: 8 },
    );
    return views.flat();
  });

const linkRecords = (app: AppId, subject: string | null, requirement?: string) =>
  Effect.gen(function* () {
    const sql = yield* policyDatabase;
    return yield* sql`select l.requirement, l.account, l.created_at as "createdAt",
        l.linked_by as "linkedBy", u.name as "linkedByName",
        coalesce(d.requirements::jsonb -> 'accounts' -> l.requirement ->> 'scope' = 'app'
          and d.requirements::jsonb -> 'accounts' -> l.requirement ->> 'contributed' = 'true', false) as contributed
      from hosted_app_account_links l left join "user" u on u.id = l.linked_by
      join executor_apps a on a.id = l.app
      left join executor_deployments d on d.id = a.active_deployment
      where l.app = ${app}
        and ${subject === null ? sql`l.subject is null` : sql`l.subject = ${subject}`}
        and ${requirement === undefined ? sql`true` : sql`l.requirement = ${requirement}`}
      order by l.requirement, l.created_at, l.account`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(LinkRecord))),
      Effect.mapError(() => new StorageError()),
    );
  });

const userLinkRecords = (app: AppId, requirement?: string) =>
  Effect.gen(function* () {
    const subject = yield* caller;
    const usable = new Set(
      (yield* callerLinkedAccounts([app])).map((link) => `${link.requirement}\u0000${link.id}`),
    );
    return (yield* linkRecords(app, subject, requirement)).filter((record) =>
      usable.has(`${record.requirement}\u0000${record.account}`),
    );
  });

const scopedRequirement = (app: App, scope: AccountScope, requirement: string) => {
  const required = Object.hasOwn(app.requirements.accounts, requirement)
    ? app.requirements.accounts[requirement]
    : undefined;
  return required === undefined || required.scope !== scope
    ? Effect.fail(
        new RequirementMismatch({ app: app.id, requirement, scope, reason: "requirement" }),
      )
    : Effect.succeed(required);
};

const requirementView = (
  executor: Executor,
  owner: OwnerId,
  app: App,
  scope: AccountScope,
  requirement: string,
  linked: ReadonlyArray<LinkRecord>,
) =>
  Effect.gen(function* () {
    const required = yield* scopedRequirement(app, scope, requirement);
    const { access } = yield* requireCurrentAppAccess(app.id, "read");
    const canContribute =
      scope === "user" || (required.contributed ? access.canUse : access.canManage);
    const all = yield* executor.accounts.list({ owner, provider: required.provider });
    const byId = new Map(all.map((account) => [account.id as string, account]));
    const linkedAccounts = linked.flatMap((record) => {
      const account = byId.get(record.account);
      return account === undefined ? [] : [account];
    });
    const linkedIds = new Set(linkedAccounts.map((account) => account.id));
    const usable = (yield* visibleAccounts(all)).filter((account) => !linkedIds.has(account.id));
    return {
      requirement,
      scope,
      provider: required.provider,
      cardinality: required.cardinality,
      canContribute,
      accounts: [
        ...linkedAccounts.map((account: Account) => ({ account, linked: true })),
        ...usable.map((account: Account) => ({ account, linked: false })),
      ],
    } satisfies AppAccountRequirement;
  });

const isNewFormat = (executor: Executor, app: App) =>
  appsHostAgentAccounts(executor) !== undefined &&
  (app.accounts !== undefined || app.hostDeployment !== undefined);

const agentLinks = (
  executor: Executor,
  app: App,
  owner: { readonly kind: "app" } | { readonly kind: "user"; readonly userId: string },
  requirement?: string,
) => {
  const links = appsHostAgentAccounts(executor);
  return links === undefined
    ? Effect.fail(new StorageError())
    : links.links({ app: app.id, owner, requirement });
};

const stillUsable = (
  executor: Executor,
  owner: OwnerId,
  app: string,
  links: ReadonlyArray<AgentLink>,
) =>
  Effect.gen(function* () {
    if (links.length === 0) return links;
    const wanted = new Set(links.map((link) => link.account));
    const usable = new Set(
      (yield* visibleAccounts(
        (yield* executor.accounts.list({ owner })).filter((account) => wanted.has(account.id)),
      )).map((account) => account.id as string),
    );
    const policy = yield* CurrentPolicy;
    const pinned = links[0] === undefined ? undefined : policyPins(policy, "", AppId.make(app));
    return links.filter(
      (link) =>
        usable.has(link.account) &&
        (pinned === undefined || pinned.accounts.includes(link.account)),
    );
  });

const newFormatLinkViews = (
  executor: Executor,
  owner: OwnerId,
  app: AppId,
  links: ReadonlyArray<AgentLink>,
  canRemove = true,
) =>
  Effect.map(linkViews(executor, owner, app, links, true, canRemove), (views) =>
    views.map((view): AppAccountLink => {
      const check = links.find(
        (link) => link.requirement === view.requirement && link.account === view.account.id,
      )?.check;
      return check === undefined ? view : { ...view, check };
    }),
  );

const newFormatRequirementView = (
  executor: Executor,
  owner: OwnerId,
  app: App,
  scope: AccountScope,
  requirement: string,
  linked: ReadonlyArray<AgentLink>,
  canContribute: boolean,
) =>
  Effect.gen(function* () {
    const need = accountNeeds(app).find(
      (entry) => entry.name === requirement && entry.scope === scope,
    );
    if (need === undefined)
      return yield* new RequirementMismatch({
        app: app.id,
        requirement,
        scope,
        reason: "requirement",
      });
    const all = yield* executor.accounts.list({ owner, provider: need.provider });
    const byId = new Map(all.map((account) => [account.id as string, account]));
    const linkedAccounts = linked.flatMap((record) => {
      const account = byId.get(record.account);
      return account === undefined ? [] : [account];
    });
    const linkedIds = new Set(linkedAccounts.map((account) => account.id));
    const usable = (yield* visibleAccounts(all)).filter((account) => !linkedIds.has(account.id));
    return {
      requirement,
      scope,
      provider: need.provider,
      cardinality: need.cardinality,
      canContribute,
      accounts: [
        ...linkedAccounts.map((account: Account) => ({ account, linked: true })),
        ...usable.map((account: Account) => ({ account, linked: false })),
      ],
    } satisfies AppAccountRequirement;
  });

const newFormatUnlink = (
  executor: Executor,
  app: App,
  owner: { readonly kind: "app" } | { readonly kind: "user"; readonly userId: string },
  params: { readonly requirement: string; readonly account: AccountId },
) =>
  Effect.gen(function* () {
    const links = appsHostAgentAccounts(executor);
    if (links === undefined) return yield* new StorageError();
    const removed = yield* links.unlink({
      app: app.id,
      owner,
      requirement: params.requirement,
      account: params.account,
    });
    if (!removed) return yield* new AccountNotFound({ account: params.account });
    return { requirement: params.requirement, account: params.account };
  });

const newFormatLink = (
  executor: Executor,
  owner: OwnerId,
  app: App,
  scope: AccountScope,
  user: string,
  params: { readonly requirement: string; readonly account: AccountId },
) =>
  Effect.gen(function* () {
    const links = appsHostAgentAccounts(executor);
    if (links === undefined) return yield* new StorageError();
    const need = accountNeeds(app).find(
      (entry) => entry.name === params.requirement && entry.scope === scope,
    );
    if (need === undefined)
      return yield* new RequirementMismatch({
        app: app.id,
        requirement: params.requirement,
        scope,
        reason: "requirement",
      });
    const account = yield* executor.accounts.get({ owner, account: params.account });
    if (account.provider !== need.provider)
      return yield* new RequirementMismatch({
        app: app.id,
        requirement: params.requirement,
        scope,
        reason: "provider",
      });
    const warning = yield* links
      .link({
        app: { id: app.id, owner: app.owner },
        requirement: params.requirement,
        account: params.account,
        subject: user,
      })
      .pipe(
        Effect.catchTag("AccountConnectionRefused", () => Effect.fail(new OrganizationForbidden())),
      );
    const linked = (yield* links.links({
      app: app.id,
      owner: scope === "app" ? { kind: "app" } : { kind: "user", userId: user },
      requirement: params.requirement,
    })).filter((link) => link.account === params.account);
    const [view] = yield* newFormatLinkViews(executor, owner, app.id, linked, true);
    if (view === undefined) return yield* new AccountNotFound({ account: params.account });
    return warning === undefined ? view : { ...view, check: warning };
  });

const wake = Effect.flatten(ScheduleWakeup);

const savedLink = (
  executor: Executor,
  owner: OwnerId,
  app: AppId,
  subject: string | null,
  requirement: string,
  account: AccountId,
) =>
  Effect.gen(function* () {
    const records = (yield* linkRecords(app, subject, requirement)).filter(
      (record) => record.account === account,
    );
    const { access } = yield* requireCurrentAppAccess(app, "read");
    const [view] = yield* linkViews(
      executor,
      owner,
      app,
      records,
      subject !== null || access.canManage,
    );
    if (view === undefined) return yield* new AccountNotFound({ account });
    return view;
  });

const connect = (
  services: {
    readonly auth: SessionAuthentication["Service"];
    readonly api: BearerAuthentication["Service"];
  },
  scope: AccountScope,
  params: { readonly app: AppId; readonly requirement: string },
  payload: { readonly account?: AccountId | undefined },
) =>
  Effect.gen(function* () {
    const owner = yield* currentOwner;
    const connection = yield* connectAccount(owner, {
      app: params.app,
      requirement: params.requirement,
      scope,
      ...payload,
    });
    return {
      ...connection,
      url: yield* connectionUrl(services.auth, services.api, connection.id),
      redirectUri: accountOAuthRedirectUri(services.auth),
    };
  });

export const hostedAppAccountHandlers = HttpApiBuilder.group(HostedApi, "appAccounts", (handlers) =>
  Effect.gen(function* () {
    const services = { auth: yield* SessionAuthentication, api: yield* BearerAuthentication };
    return handlers
      .handle("appList", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* currentOwner;
          const executor = yield* Effect.flatten(HostedExecutor);
          const { access } = yield* requireCurrentAppAccess(params.app, "read");
          const app = yield* executor.apps.get({ owner, app: params.app });
          if (isNewFormat(executor, app))
            return yield* newFormatLinkViews(
              executor,
              owner,
              params.app,
              yield* agentLinks(executor, app, { kind: "app" }),
              access.canManage,
            );
          const records = yield* linkRecords(params.app, null);
          return yield* linkViews(executor, owner, params.app, records, access.canManage);
        }),
      )
      .handle("appGet", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* currentOwner;
          const executor = yield* Effect.flatten(HostedExecutor);
          const { access } = yield* requireCurrentAppAccess(params.app, "read");
          const app = yield* executor.apps.get({ owner, app: params.app });
          if (isNewFormat(executor, app))
            return yield* newFormatRequirementView(
              executor,
              owner,
              app,
              "app",
              params.requirement,
              yield* agentLinks(executor, app, { kind: "app" }, params.requirement),
              access.canManage,
            );
          if (!app.requirements.accounts[params.requirement]?.contributed)
            yield* requireCurrentAppAccess(params.app, "manage");
          const linked = yield* linkRecords(params.app, null, params.requirement);
          return yield* requirementView(executor, owner, app, "app", params.requirement, linked);
        }),
      )
      .handle("appLink", ({ params }) =>
        Effect.gen(function* () {
          const user = yield* caller;
          const owner = yield* currentOwner;
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* executor.apps.get({ owner, app: params.app });
          if (isNewFormat(executor, app))
            return yield* newFormatLink(executor, owner, app, "app", user, params);
          yield* requireRequirementAccess({ ...params, scope: "app" });
          yield* requireAccountOwner(params.account);
          yield* executor.accounts.get({ owner, account: params.account });
          const changed = yield* lockedChange(
            executor,
            { ...params, access: "contribute" },
            (sql) =>
              addLink(sql, executor.webhooks, {
                app: params.app,
                requirement: params.requirement,
                account: params.account,
                subject: null,
                linkedBy: user,
              }),
          );
          if (changed) yield* wake;
          return yield* savedLink(
            executor,
            owner,
            params.app,
            null,
            params.requirement,
            params.account,
          );
        }),
      )
      .handle("appUnlink", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* currentOwner;
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* executor.apps.get({ owner, app: params.app });
          if (isNewFormat(executor, app))
            return yield* newFormatUnlink(executor, app, { kind: "app" }, params);
          const removed = yield* lockedChange(executor, { ...params, access: "remove" }, (sql) =>
            removeLink(sql, executor.webhooks, {
              app: params.app,
              requirement: params.requirement,
              account: params.account,
              subject: null,
            }),
          );
          if (!removed) return yield* new AccountNotFound({ account: params.account });
          yield* wake;
          return { requirement: params.requirement, account: params.account };
        }),
      )
      .handle("appConnect", ({ params, payload }) => connect(services, "app", params, payload))
      .handle("userList", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* currentOwner;
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* usableApp(executor, owner, params.app);
          if (isNewFormat(executor, app))
            return yield* newFormatLinkViews(
              executor,
              owner,
              params.app,
              yield* stillUsable(
                executor,
                owner,
                params.app,
                yield* agentLinks(executor, app, { kind: "user", userId: yield* caller }),
              ),
            );
          const records = yield* userLinkRecords(params.app);
          return yield* linkViews(executor, owner, params.app, records, true);
        }),
      )
      .handle("userGet", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* currentOwner;
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* usableApp(executor, owner, params.app);
          if (isNewFormat(executor, app))
            return yield* newFormatRequirementView(
              executor,
              owner,
              app,
              "user",
              params.requirement,
              yield* stillUsable(
                executor,
                owner,
                params.app,
                yield* agentLinks(
                  executor,
                  app,
                  { kind: "user", userId: yield* caller },
                  params.requirement,
                ),
              ),
              true,
            );
          const linked = yield* userLinkRecords(params.app, params.requirement);
          return yield* requirementView(executor, owner, app, "user", params.requirement, linked);
        }),
      )
      .handle("userLink", ({ params }) =>
        Effect.gen(function* () {
          const user = yield* caller;
          const owner = yield* currentOwner;
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* usableApp(executor, owner, params.app);
          yield* requireAccountOwner(params.account);
          if (isNewFormat(executor, app))
            return yield* newFormatLink(executor, owner, app, "user", user, params);
          yield* executor.accounts.get({ owner, account: params.account });
          const changed = yield* lockedChange(
            executor,
            { app: params.app, access: "use", account: params.account },
            (sql) =>
              addLink(sql, executor.webhooks, {
                app: params.app,
                requirement: params.requirement,
                account: params.account,
                subject: user,
                linkedBy: user,
              }),
          );
          if (changed) yield* wake;
          return yield* savedLink(
            executor,
            owner,
            params.app,
            user,
            params.requirement,
            params.account,
          );
        }),
      )
      .handle("userUnlink", ({ params }) =>
        Effect.gen(function* () {
          const user = yield* caller;
          const owner = yield* currentOwner;
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* executor.apps.get({ owner, app: params.app });
          if (isNewFormat(executor, app))
            return yield* newFormatUnlink(executor, app, { kind: "user", userId: user }, params);
          const sql = yield* policyDatabase;
          const removed = yield* executor[StorageHost].transaction(
            removeLink(sql, executor.webhooks, {
              app: params.app,
              requirement: params.requirement,
              account: params.account,
              subject: user,
            }),
          );
          if (!removed) return yield* new AccountNotFound({ account: params.account });
          yield* wake;
          return { requirement: params.requirement, account: params.account };
        }),
      )
      .handle("userConnect", ({ params, payload }) => connect(services, "user", params, payload));
  }),
);
