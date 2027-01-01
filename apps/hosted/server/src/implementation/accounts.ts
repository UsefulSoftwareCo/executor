import { accountOAuthRedirectUri } from "./account-oauth-redirect.ts";
import { audited } from "./security-audit.ts";
import { ScheduleWakeup } from "../contracts/schedules.ts";
import { CurrentPolicy } from "../contracts/authorization.ts";
import { permittedAppIds, permittedTargets } from "@executor-js/authorization";
import { OrganizationForbidden } from "../contracts/organization.ts";
import { OrganizationTombstones } from "../contracts/organization-removal.ts";
import { presentMembership } from "./organization.ts";
import {
  recordConnection,
  checkConnection,
  createdConnectionOrganization,
} from "./connection-policy.ts";
import { AccountGrants } from "./proofs/account-access.ts";
import { AccountTargets } from "../contracts/account-grants.ts";
import {
  currentResourceAuthority,
  policyDatabase,
  requireAppAccess,
  usableAppLinks,
  usableLinks,
  visibleApps,
  visibleAccounts,
} from "./resource-policy.ts";
import {
  accountNeeds,
  AccountHealthReadAhead,
  AppId,
  type AccountConnection,
  type AccountConnectionId,
  type AccountScope,
  type AccountHealth,
  type AccountId,
  type App,
  type Executor,
  type OwnerId,
  type OAuthClientSelection,
  type JsonObject,
  RequestInvalid,
  StorageError,
  textWithoutNul,
} from "@executor-js/sdk/core";
import { connectionClient, usableOAuthClients } from "./oauth-clients.ts";
import { Effect, Option, Redacted, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { HostedApi } from "../contracts/api.ts";
import {
  BearerAuthentication,
  SessionAuthentication,
  CurrentPrincipal,
  CurrentUserId,
} from "../contracts/auth.ts";
import {
  OrganizationReference,
  OrganizationSlug,
  organizationOwner,
} from "../contracts/organization.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { currentOrganizationSlug, currentOwner, ownedConnection } from "./access.ts";
import { appLinkApps } from "./app-accounts.ts";
import { AccountLinkedToApp, ExecutorKeyRefused } from "../contracts/accounts.ts";
import { visibleAccountRefusal } from "./webhooks.ts";
import { RequirementMismatch } from "../contracts/app-accounts.ts";

const LinkedApp = Schema.Struct({ app: AppId, personal: Schema.Boolean });
const linkedApps = (owner: OwnerId, account: AccountId) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    const policy = yield* CurrentPolicy;
    const subject = yield* CurrentUserId;
    if (subject === undefined) return yield* new OrganizationForbidden();
    const sql = yield* policyDatabase;
    const rows = yield* sql`select l.app, true as personal
        from ${usableLinks(sql, { subject, account })}
      union
      select l.app, false as personal from ${usableAppLinks(sql, { account })}`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(LinkedApp))),
      Effect.catchTags({
        SqlError: () => new StorageError(),
        SchemaError: () => new StorageError(),
      }),
    );
    const permitted = permittedAppIds(policy);
    const ids = [
      ...new Set(
        rows.flatMap((row) => {
          if (permitted !== undefined && !permitted.includes(row.app)) return [];
          if (!row.personal) return [row.app];
          const targets = permittedTargets(policy.tools, row.app);
          return targets === undefined || targets.accounts.has(account) ? [row.app] : [];
        }),
      ),
    ].sort();
    if (ids.length === 0) return [];
    return yield* executor.apps.list({ owner, ids }).pipe(Effect.flatMap(visibleApps));
  });
export const getAccount = Effect.gen(function* () {
  const { owner, account } = yield* AccountGrants.inspect;
  const executor = yield* Effect.flatten(HostedExecutor);
  const [metadata, provider, apps] = yield* Effect.all(
    [
      executor.accounts.get({ owner, account }),
      executor.accounts.provider({ owner, account }),
      linkedApps(owner, account),
    ],
    { concurrency: "unbounded" },
  );
  const [health, { revocation }] = yield* Effect.all(
    [
      executor.accounts
        .health({
          owner,
          account,
          apps: apps.map((app) => app.id),
        })
        .pipe(Effect.provideService(AccountHealthReadAhead, { apps })),
      executor.accounts
        .revocation({ owner, account })
        .pipe(Effect.catchTag("CredentialsError", () => new StorageError())),
    ],
    { concurrency: "unbounded" },
  );
  return {
    account: metadata,
    provider,
    apps,
    health: visibleHealth(health, apps),
    revocation,
    canManage: true,
  };
});
const visibleHealth = (health: AccountHealth, apps: readonly App[]): AccountHealth => {
  const visible = new Set(apps.map((app) => app.id));
  return { ...health, apps: health.apps.filter((entry) => visible.has(entry.app)) };
};
export const checkCredentials = (
  owner: OwnerId,
  input: Omit<Parameters<Executor["apps"]["checkCredentials"]>[0], "owner">,
) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    yield* requireAppAccess(input.app, "use");
    return yield* executor.apps.checkCredentials({ ...input, owner });
  });
export const checkAccount = Effect.gen(function* () {
  const { owner, account } = yield* AccountGrants.use;
  const executor = yield* Effect.flatten(HostedExecutor);
  const apps = yield* linkedApps(owner, account);
  const health = yield* executor.accounts
    .check({ owner, account, apps: apps.map((app) => app.id) })
    .pipe(audited("credential.read", { kind: "account", id: () => account }, { purpose: "check" }));
  return visibleHealth(health, apps);
});
export const oauthSetup = (
  owner: OwnerId,
  input: Omit<Parameters<Executor["accountConnections"]["oauthSetup"]>[0], "owner">,
) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    const policy = yield* CurrentPolicy;
    const apps = yield* executor.apps
      .list({ owner, ids: permittedAppIds(policy) })
      .pipe(Effect.flatMap(visibleApps));
    const installed = apps.some((app) =>
      accountNeeds(app).some((need) => need.provider === input.provider),
    );
    if (
      !installed &&
      (policy.tools.kind !== "all" ||
        (yield* executor.accounts
          .list({ owner, provider: input.provider })
          .pipe(Effect.flatMap(visibleAccounts))).length === 0)
    )
      return yield* new OrganizationForbidden();
    const { account, ...method } = input;
    const reconnecting =
      account === undefined
        ? []
        : yield* executor.accounts.list({ owner, provider: input.provider }).pipe(
            Effect.map((accounts) => accounts.filter((found) => found.id === account)),
            Effect.flatMap(visibleAccounts),
          );
    const setup = yield* executor.accountConnections.oauthSetup({
      ...method,
      owner,
      ...(reconnecting[0] === undefined ? {} : { account: reconnecting[0].id }),
    });
    if (setup.grant === "client_credentials") return { ...setup, clients: [] };
    const actor = yield* currentResourceAuthority;
    const clients = yield* usableOAuthClients(executor, owner, actor, setup.issuer);
    const elsewhere =
      setup.namedIssuer === undefined
        ? []
        : yield* usableOAuthClients(executor, owner, actor, setup.namedIssuer);
    return {
      ...setup,
      clients,
      ...(elsewhere.length === 0 ? {} : { savedForNamedIssuer: true as const }),
    };
  });

export const removeAccount = ({
  owner,
  account,
}: {
  readonly owner: OwnerId;
  readonly account: AccountId;
}) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    yield* executor.accounts.get({ owner, account });
    const [first, ...rest] = yield* appLinkApps(yield* policyDatabase, account);
    if (first !== undefined)
      return yield* new AccountLinkedToApp({ account, apps: [first, ...rest] });
    return yield* executor.accounts
      .remove({ owner, account })
      .pipe(
        Effect.catchTag("AccountWebhooksActive", (refusal) =>
          Effect.flatMap(visibleAccountRefusal(executor, refusal), Effect.fail),
        ),
      );
  }).pipe(audited("account.disconnect", { kind: "account", id: () => account }));
export const disconnectAccount = Effect.flatMap(AccountGrants.delete, removeAccount);
export const updateAccount = (metadata: {
  readonly label?: string | undefined;
  readonly description?: string | null | undefined;
}) =>
  Effect.gen(function* () {
    const { owner, account } = yield* AccountGrants.rename;
    const executor = yield* Effect.flatten(HostedExecutor);
    return yield* executor.accounts.update({ ...metadata, owner, account });
  });
export const connectAccount = (
  owner: OwnerId,
  input: {
    readonly app: AppId;
    readonly requirement: string;
    readonly scope: AccountScope;
    readonly account?: AccountId | undefined;
  },
) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    yield* requireAppAccess(input.app, input.scope === "app" ? "manage" : "use");
    const app = yield* executor.apps.get({ owner, app: input.app });
    const required =
      app.accounts !== undefined || app.hostDeployment !== undefined
        ? accountNeeds(app).find((need) => need.name === input.requirement)
        : Object.hasOwn(app.requirements.accounts, input.requirement)
          ? app.requirements.accounts[input.requirement]
          : undefined;
    if (required === undefined || required.scope !== input.scope)
      return yield* new RequirementMismatch({
        app: input.app,
        requirement: input.requirement,
        scope: input.scope,
        reason: "requirement",
      });
    if (input.account !== undefined)
      yield* AccountGrants.reconnect.pipe(
        Effect.provideService(AccountTargets.reconnect, { account: input.account }),
      );
    return yield* executor.accountConnections
      .create({
        owner,
        target: { app: input.app, requirement: input.requirement, scope: input.scope },
        ...(input.account === undefined ? {} : { account: input.account }),
      })
      .pipe(Effect.flatMap((connection) => recordConnection(connection, input.scope)));
  });
export const connectionUrl = (
  auth: SessionAuthentication["Service"],
  api: BearerAuthentication["Service"],
  connection: AccountConnectionId,
) =>
  Effect.gen(function* () {
    const slug = yield* currentOrganizationSlug(auth, api);
    return `${auth.origin}/org/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connection)}`;
  });
export const getConnection = (
  owner: OwnerId,
  input: Omit<Parameters<Executor["accountConnections"]["get"]>[0], "owner">,
) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    const connection = yield* ownedConnection(executor, owner, input.connection);
    yield* checkConnection(connection);
    return connection;
  });
const ExecutorKeyFields = Schema.Struct({ token: Schema.String, organization: Schema.String });
const checkExecutorKey = (owner: OwnerId, app: AppId, fields: Redacted.Redacted<JsonObject>) =>
  Effect.gen(function* () {
    if (!owner.startsWith("organization:")) return;
    const sql = yield* policyDatabase;
    const rows = yield* sql`select id from "organization"
      where id = ${owner.slice("organization:".length)}
      and metadata::jsonb -> 'executorDefaults' ->> 'app' = ${app}`.pipe(
      Effect.mapError(() => new StorageError()),
    );
    if (rows.length === 0) return;
    const entered = Option.getOrUndefined(
      Schema.decodeUnknownOption(ExecutorKeyFields)(Redacted.value(fields)),
    );
    if (entered === undefined) return;
    const organization = Option.getOrUndefined(
      Schema.decodeUnknownOption(OrganizationReference)(entered.organization),
    );
    if (organization === undefined)
      return yield* new ExecutorKeyRefused({ reason: "organization" });
    const api = yield* BearerAuthentication;
    yield* api
      .authenticate(
        new Headers({
          authorization: `Bearer ${entered.token}`,
          "x-executor-organization": organization,
        }),
        organization,
      )
      .pipe(
        Effect.catchTags({
          Unauthorized: () => new ExecutorKeyRefused({ reason: "token" }),
          OrganizationForbidden: () =>
            Effect.gen(function* () {
              const user = yield* CurrentUserId;
              const named =
                yield* sql`select o.id from "organization" o join member m on m."organizationId" = o.id
                where m."userId" = ${user ?? null} and o.name = ${entered.organization} limit 1`.pipe(
                  Effect.mapError(() => new StorageError()),
                );
              return yield* new ExecutorKeyRefused({
                reason: named.length === 0 ? "unreachable" : "organization",
              });
            }),
        }),
      );
  });
const checkNewLabel = (connection: AccountConnection, label: string | undefined) =>
  label?.includes("\0") === true &&
  connection.reconnectAccount === null &&
  connection.state.status === "pending"
    ? Effect.fail(
        new RequestInvalid({
          part: "body",
          issues: [{ path: "$.label", expected: `Expected ${textWithoutNul}` }],
        }),
      )
    : Effect.void;
export const submitConnection = (
  owner: OwnerId,
  input: Omit<Parameters<Executor["accountConnections"]["submit"]>[0], "owner">,
) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    const connection = yield* ownedConnection(executor, owner, input.connection);
    yield* checkConnection(connection);
    yield* checkNewLabel(connection, input.label);
    if (input.method === "apiKey")
      yield* checkExecutorKey(owner, connection.target.app, input.fields);
    return yield* executor.accountConnections.submit({ ...input, owner }).pipe(
      audited(
        "account.connect",
        { kind: "account", id: (account) => account.id },
        { app: connection.target.app, method: "credentials" },
      ),
      Effect.tap(() => Effect.flatten(ScheduleWakeup)),
    );
  });
export const startOAuth = (
  owner: OwnerId,
  input: Omit<Parameters<Executor["accountConnections"]["startOAuth"]>[0], "owner" | "client"> & {
    readonly client?: OAuthClientSelection | undefined;
  },
) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    const connection = yield* ownedConnection(executor, owner, input.connection);
    yield* checkConnection(connection);
    yield* checkNewLabel(connection, input.label);
    const client = yield* connectionClient(executor, owner, input);
    const { client: _selected, ...rest } = input;
    return yield* executor.accountConnections.startOAuth({
      ...rest,
      owner,
      ...(client === undefined ? {} : { client }),
    });
  });
export const completeOAuth = (
  owner: OwnerId,
  input: Omit<Parameters<Executor["accountConnections"]["completeOAuth"]>[0], "owner">,
) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    const connection = yield* ownedConnection(executor, owner, input.connection);
    yield* checkConnection(connection);
    return yield* executor.accountConnections.completeOAuth({ ...input, owner }).pipe(
      audited(
        "account.connect",
        { kind: "account", id: (account) => account.id },
        { app: connection.target.app, method: "oauth" },
      ),
      Effect.tap(() => Effect.flatten(ScheduleWakeup)),
    );
  });

export const hostedAccountHandlers = HttpApiBuilder.group(HostedApi, "accounts", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* SessionAuthentication;
    const api = yield* BearerAuthentication;
    const redirectUri = accountOAuthRedirectUri(auth);
    return handlers
      .handle("get", () => getAccount)
      .handle("checkCredentials", ({ params, payload }) =>
        Effect.flatMap(currentOwner, (owner) =>
          checkCredentials(owner, { app: params.app, ...payload }),
        ),
      )
      .handle("check", () => checkAccount)
      .handle("disconnect", () => disconnectAccount)
      .handle("update", ({ payload }) => updateAccount(payload))
      .handle("oauthSetup", ({ params, query }) =>
        Effect.flatMap(currentOwner, (owner) =>
          oauthSetup(owner, {
            provider: params.provider,
            method: params.method,
            redirectUri,
            ...(query.account === undefined ? {} : { account: query.account }),
          }),
        ),
      )
      .handle("connection", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* currentOwner;
          const connection = yield* getConnection(owner, params);
          const target = connection.target;
          const app = yield* Effect.flatten(HostedExecutor).pipe(
            Effect.flatMap((executor) => executor.apps.get({ owner, app: target.app })),
          );
          const need = accountNeeds(app).find((entry) => entry.name === target.requirement);
          return {
            ...connection,
            url: yield* connectionUrl(auth, api, connection.id),
            redirectUri,
            checkable: need?.health === true,
          };
        }),
      )
      .handle("submit", ({ params, payload }) =>
        Effect.flatMap(currentOwner, (owner) =>
          submitConnection(owner, { connection: params.connection, ...payload }).pipe(
            Effect.provideService(BearerAuthentication, api),
          ),
        ),
      )
      .handle("startOAuth", ({ params, payload }) =>
        Effect.flatMap(currentOwner, (owner) =>
          startOAuth(owner, { connection: params.connection, ...payload, redirectUri }),
        ),
      )
      .handle("completeOAuth", ({ params, payload }) =>
        Effect.flatMap(currentOwner, (owner) =>
          completeOAuth(owner, { connection: params.connection, ...payload }),
        ),
      );
  }),
);

export const hostedOAuthCallbackHandlers = HttpApiBuilder.group(
  HostedApi,
  "oauthCallback",
  (handlers) =>
    Effect.gen(function* () {
      const auth = yield* SessionAuthentication;
      const tombstones = yield* OrganizationTombstones;
      return handlers.handle("resolve", ({ payload }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          const executor = yield* Effect.flatten(HostedExecutor);
          const connection = yield* executor.accountConnections.findOAuth(payload);
          const organization = yield* createdConnectionOrganization(
            connection.id,
            principal.userId,
          );
          if (organizationOwner(organization) !== connection.owner)
            return yield* new OrganizationForbidden();
          yield* presentMembership(auth, principal, organization).pipe(
            Effect.provideService(OrganizationTombstones, tombstones),
          );
          const request = yield* HttpServerRequest.HttpServerRequest;
          const organizationSlug = yield* auth
            .organizationSlug(new Headers(request.headers), organization)
            .pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(OrganizationSlug)),
              Effect.catchTag("SchemaError", () => new StorageError()),
            );
          return {
            organizationSlug,
            connection: connection.id,
            app: connection.target.app,
            redirectUri: connection.redirectUri,
            reconnect: connection.reconnectAccount !== null,
          };
        }),
      );
    }),
);

export const hostedOAuthCallback = Effect.gen(function* () {
  const { origin } = yield* SessionAuthentication;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = new URL(request.url, "https://callback.internal");
  return HttpServerResponse.redirect(`${origin}/oauth/callback${url.search}`).pipe(
    HttpServerResponse.setHeader("cache-control", "no-store"),
    HttpServerResponse.setHeader("referrer-policy", "no-referrer"),
  );
});
