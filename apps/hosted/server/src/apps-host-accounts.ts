import { Effect, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import type { SqlClient } from "effect/sql";
import {
  AccountConnectionRefused,
  AccountId,
  CurrentActor,
  StorageError,
  type AppId,
  type Executor,
  type OwnerId,
} from "@executor-js/sdk/core";
import type { SessionAuthentication } from "./contracts/auth.ts";
import { GroupDatabase } from "./contracts/groups.ts";
import { organizationPresent } from "./implementation/organization-removals.ts";
import { audited, recordSecurityAudit } from "./implementation/security-audit.ts";
import { OrganizationForbidden, OrganizationId } from "./contracts/organization.ts";
import {
  ownedAccountIds,
  resourceAuthority,
  resourceAuthorityForApp,
  type ResourceAuthority,
} from "./implementation/resource-policy.ts";

type AppRef = { readonly id: AppId; readonly owner: OwnerId };
type AccountScope = "user" | "app";
type AppAction =
  | "accounts.read"
  | "accounts.connect"
  | "accounts.link"
  | "accounts.unlink"
  | "accounts.check"
  | "settings.read"
  | "settings.write"
  | "settings.check";

export type HostedPagesRequest =
  | {
      readonly action: AppAction;
      readonly app: AppRef;
      readonly scope?: AccountScope | undefined;
      readonly member?: string | undefined;
    }
  | {
      readonly action: "accounts.uses";
      readonly account: { readonly id: string; readonly owner: OwnerId };
    }
  | {
      readonly action: "members.endLinks";
      readonly owner: OwnerId;
      readonly member: string;
      readonly app?: AppRef | undefined;
    }
  | {
      readonly action: "connections.return";
      readonly app: AppRef;
      readonly startedBy: string;
    };

const organizationOf = (owner: string) =>
  owner.startsWith("organization:")
    ? Schema.decodeUnknownEffect(OrganizationId)(owner.slice("organization:".length)).pipe(
        Effect.mapError(() => new OrganizationForbidden()),
      )
    : Effect.fail(new OrganizationForbidden());

const appAuthority = (app: AppRef, user: string | undefined) =>
  Effect.flatMap(organizationOf(app.owner), (organization) =>
    resourceAuthorityForApp(organization, user, app.id),
  );

const usableAs =
  (sql: SqlClient.SqlClient, actor: ResourceAuthority) => (accounts: ReadonlyArray<string>) =>
    ownedAccountIds(accounts.filter(Schema.is(AccountId)), actor).pipe(
      Effect.map((owned) => new Set<string>(owned)),
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
    );

const permits = (
  access: { readonly canUse: boolean; readonly canManage: boolean },
  user: string,
  request: Exclude<
    HostedPagesRequest,
    { readonly action: "accounts.uses" | "members.endLinks" | "connections.return" }
  >,
) => {
  const self = request.member === undefined || request.member === user;
  const reads = access.canUse || access.canManage;
  switch (request.action) {
    case "accounts.read":
    case "accounts.check":
      return reads;
    case "accounts.connect":
    case "accounts.link":
      return request.scope === "app"
        ? access.canManage
        : request.scope === "user" && self && access.canUse;
    case "accounts.unlink":
      return request.scope === "app" ? access.canManage : access.canManage || (self && reads);
    case "settings.read":
    case "settings.write":
    case "settings.check":
      return access.canManage;
  }
};

export const hostedAppsHostPagesAccess =
  (sql: SqlClient.SqlClient, session: SessionAuthentication["Service"]) =>
  (request: HostedPagesRequest) =>
    Effect.gen(function* () {
      const http = yield* HttpServerRequest.HttpServerRequest;
      if (http.headers.authorization !== undefined) return yield* new OrganizationForbidden();
      if (http.method !== "GET" && http.method !== "HEAD" && http.headers.origin !== session.origin)
        return yield* new OrganizationForbidden();
      const principal = yield* session.current(new Headers(http.headers));
      if (principal === null) return yield* new OrganizationForbidden();
      const user = principal.userId;
      if (request.action === "accounts.uses") {
        const actor = yield* Effect.flatMap(organizationOf(request.account.owner), (organization) =>
          resourceAuthority(organization, user),
        );
        const owned = yield* usableAs(sql, actor)([request.account.id]);
        if (!owned.has(request.account.id)) return yield* new OrganizationForbidden();
        return { userId: user, seesEveryMember: false, usableAccounts: usableAs(sql, actor) };
      }
      if (request.action === "members.endLinks") {
        if (request.app !== undefined) {
          if (request.app.owner !== request.owner) return yield* new OrganizationForbidden();
          const { actor, access } = yield* appAuthority(request.app, user);
          if (!access.canManage) return yield* new OrganizationForbidden();
          return { userId: user, seesEveryMember: true, usableAccounts: usableAs(sql, actor) };
        }
        const actor = yield* Effect.flatMap(organizationOf(request.owner), (organization) =>
          resourceAuthority(organization, user),
        );
        if (actor.role === "member") return yield* new OrganizationForbidden();
        return { userId: user, seesEveryMember: true, usableAccounts: usableAs(sql, actor) };
      }
      if (request.action === "connections.return") {
        if (request.startedBy !== user) return yield* new OrganizationForbidden();
        const { actor, access } = yield* appAuthority(request.app, user);
        if (!access.canUse && !access.canManage) return yield* new OrganizationForbidden();
        return { userId: user, seesEveryMember: false, usableAccounts: usableAs(sql, actor) };
      }
      const { actor, access } = yield* appAuthority(request.app, user);
      if (!permits(access, user, request)) return yield* new OrganizationForbidden();
      return {
        userId: user,
        seesEveryMember: access.canManage,
        usableAccounts: usableAs(sql, actor),
      };
    }).pipe(Effect.provideService(GroupDatabase, Effect.succeed(sql)));

interface PageLink {
  readonly app: AppRef;
  readonly account: string | undefined;
  readonly scope: AccountScope;
  readonly subject: string;
}

const pageLinker = (input: PageLink) => ({
  user: input.subject,
  organization: input.app.owner.startsWith("organization:")
    ? input.app.owner.slice("organization:".length)
    : undefined,
});

export const auditedPageLinks = {
  linking: <A, E, R>(input: PageLink, link: Effect.Effect<A, E, R>) =>
    link.pipe(
      audited(
        "account.link",
        { kind: "account", id: () => input.account },
        { app: input.app.id, scope: input.scope },
        pageLinker(input),
      ),
    ),
  unlinked: (input: PageLink) =>
    recordSecurityAudit({
      action: "account.unlink",
      outcome: "success",
      target: { kind: "account", id: input.account },
      detail: { app: input.app.id, scope: input.scope },
      ...pageLinker(input),
    }),
};

export const hostedAppsHostAccountRules = (sql: SqlClient.SqlClient) => {
  const provided = <A, E>(effect: Effect.Effect<A, E, GroupDatabase>) =>
    effect.pipe(Effect.provideService(GroupDatabase, Effect.succeed(sql)));

  const authorizeLink = (input: {
    readonly connection: string | null;
    readonly app: AppRef;
    readonly requirement: string;
    readonly scope: AccountScope;
    readonly subject: string;
    readonly account: { readonly id: AccountId; readonly owner: OwnerId };
  }) =>
    Effect.gen(function* () {
      const refused = new AccountConnectionRefused({
        app: input.app.id,
        requirement: input.requirement,
      });
      const { actor, access } = yield* appAuthority(input.app, input.subject).pipe(
        Effect.catchTag(["OrganizationForbidden", "AppNotFound"], () => Effect.fail(refused)),
      );
      if (!(input.scope === "app" ? access.canManage : access.canUse)) return yield* refused;
      if (input.account.owner !== input.app.owner) return yield* refused;
      if (!(yield* ownedAccountIds([input.account.id], actor)).has(input.account.id))
        return yield* refused;
      if (input.connection === null) return;
      const started = yield* sql`select 1 from hosted_connection_access
        where connection_id = ${input.connection} and organization_id = ${actor.organization}
        and creator_id = ${actor.user}
        and (target ->> 'app') = ${input.app.id}
        and (target ->> 'requirement') = ${input.requirement}
        and (target ->> 'scope') = ${input.scope}`.pipe(Effect.mapError(() => new StorageError()));
      if (started.length === 0) return yield* refused;
    }).pipe(provided);

  const mayManage = (app: AppRef, caller: { readonly user: { readonly id: string } }) =>
    appAuthority(app, caller.user.id).pipe(
      Effect.map(({ access }) => access.canManage),
      Effect.catchTag(["OrganizationForbidden", "AppNotFound"], () => Effect.succeed(false)),
      provided,
    );

  const mayUse = (app: AppRef, user: string) =>
    appAuthority(app, user).pipe(
      Effect.map(({ access }) => access.canUse),
      Effect.catchTag(["OrganizationForbidden", "AppNotFound"], () => Effect.succeed(false)),
      provided,
    );

  const mayStart = (app: string, owner: string | null) =>
    sql`select 1 from hosted_organization_removal r where 'organization:' || r.organization_id = ${
      owner ?? sql`(select a.owner from executor_apps a where a.id = ${app})`
    }`.pipe(
      Effect.map((removed) => removed.length === 0),
      Effect.mapError(() => new StorageError()),
    );

  const startConnection =
    (executor: Effect.Effect<Executor>, dashboardOrigin: string) =>
    (input: {
      readonly app: AppRef;
      readonly requirement: string;
      readonly scope: AccountScope;
      readonly caller: string;
    }) =>
      Effect.gen(function* () {
        const { actor, access } = yield* appAuthority(input.app, input.caller);
        if (!(input.scope === "app" ? access.canManage : access.canUse))
          return yield* new OrganizationForbidden();
        const connection = yield* (yield* executor).accountConnections.create({
          owner: input.app.owner,
          target: { app: input.app.id, requirement: input.requirement, scope: input.scope },
        });
        const target = JSON.stringify({
          app: input.app.id,
          requirement: input.requirement,
          scope: input.scope,
        });
        yield* sql`insert into hosted_connection_access
          (connection_id, organization_id, creator_id, target)
          values (${connection.id}, ${actor.organization}, ${actor.user}, ${target}::jsonb)`.pipe(
          Effect.mapError(() => new StorageError()),
        );
        const slug = yield* organizationSlug(actor.organization);
        return {
          connection: connection.id,
          url: new URL(
            `/org/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connection.id)}`,
            dashboardOrigin,
          ).href,
        };
      }).pipe(provided);

  const organizationSlug = (organization: string) =>
    sql<{ readonly slug: string }>`select slug from organization where id = ${organization}`.pipe(
      Effect.mapError(() => new StorageError()),
      Effect.flatMap((rows) =>
        rows[0] === undefined ? Effect.fail(new StorageError()) : Effect.succeed(rows[0].slug),
      ),
    );

  const appPages = (dashboardOrigin: string) => (owner: string) =>
    Effect.map(
      organizationSlug(
        owner.startsWith("organization:") ? owner.slice("organization:".length) : owner,
      ),
      (slug) => (app: string) =>
        new URL(`/org/${encodeURIComponent(slug)}/apps/${encodeURIComponent(app)}`, dashboardOrigin)
          .href,
    );

  const appPage = (dashboardOrigin: string) => (app: string) =>
    sql<{
      readonly slug: string;
    }>`select o.slug from executor_apps a join organization o on o.id = substr(a.owner, 14)
      where a.id = ${app} and starts_with(a.owner, 'organization:')
      and ${organizationPresent(sql, sql`o.id`)}`.pipe(
      Effect.mapError(() => new StorageError()),
      Effect.flatMap((rows) =>
        rows[0] === undefined
          ? Effect.fail(new StorageError())
          : Effect.succeed(
              new URL(
                `/org/${encodeURIComponent(rows[0].slug)}/apps/${encodeURIComponent(app)}`,
                dashboardOrigin,
              ).href,
            ),
      ),
    );

  const subject = Effect.gen(function* () {
    const user = yield* CurrentActor;
    if (user === undefined) return yield* new StorageError();
    return user;
  });

  const organizationPrefix = "organization:";

  const members = (owner: string, users: ReadonlyArray<string>) =>
    !owner.startsWith(organizationPrefix) || users.length === 0
      ? Effect.succeed(new Set<string>())
      : sql<{ readonly userId: string }>`select "userId" from member
          where "organizationId" = ${owner.slice(organizationPrefix.length)}
          and "userId" in ${sql.in(users)}
          and ${organizationPresent(sql, sql`member."organizationId"`)}`.pipe(
          Effect.map((rows) => new Set(rows.map((row) => row.userId))),
          Effect.mapError(() => new StorageError()),
        );

  const departedLinks = (owners: ReadonlyArray<string> | undefined) =>
    sql<{ readonly owner: string; readonly member: string }>`
    select distinct a.owner, l.user_id as member from apps_host_account_links l
      join executor_apps a on a.id = l.app
      where l.owner_kind = 'user' and l.state = 'linked'
      and a.owner like ${`${organizationPrefix}%`}${owners === undefined ? sql`` : sql` and a.owner in ${sql.in(owners)}`}
      and not exists (
        select 1 from member m
        where m."organizationId" = substr(a.owner, ${organizationPrefix.length + 1})
        and m."userId" = l.user_id
      )
      limit 200`.pipe(Effect.mapError(() => new StorageError()));

  return {
    authorizeLink,
    mayManage,
    mayUse,
    mayStart,
    startConnection,
    appPage,
    appPages,
    subject,
    members,
    departedLinks,
  };
};
