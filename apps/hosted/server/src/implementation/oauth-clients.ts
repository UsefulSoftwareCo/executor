import {
  accountNeeds,
  OAuthClientNotEditable,
  OAuthClientReference,
  StorageError,
  StorageHost,
  type Executor,
  type HttpUrl,
  type OAuthClient,
  type OAuthClientId,
  type OAuthClientSelection,
  type OwnerId,
  type ProviderId,
} from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedApi } from "../contracts/api.ts";
import { SessionAuthentication } from "../contracts/auth.ts";
import { accountOAuthRedirectUri } from "./account-oauth-redirect.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { OrganizationForbidden, organizationOwner } from "../contracts/organization.ts";
import {
  AccessConflict,
  type AccessRevision,
  type AppAudience,
} from "../contracts/resource-access.ts";
import { requireGroupSharing } from "./group-sharing.ts";
import { oauthClientAudience } from "./resource-lifecycle.ts";
import { audited } from "./security-audit.ts";
import {
  currentResourceAuthority,
  oauthClientAccesses,
  policyDatabase,
  requireOAuthClientAccessAs,
  type ResourceAuthority,
} from "./resource-policy.ts";

const administrator = Effect.gen(function* () {
  const actor = yield* currentResourceAuthority;
  if (actor.role === "member") return yield* new OrganizationForbidden();
  return actor;
});

const signsInWithClient = (method: { readonly type: string; readonly grant?: string }) =>
  method.type === "oauth2" &&
  method.grant !== "client_credentials" &&
  method.grant !== "jwt_bearer";

export const oauthClientDirectory = (redirectUri: typeof HttpUrl.Type) =>
  Effect.gen(function* () {
    const actor = yield* administrator;
    const executor = yield* Effect.flatten(HostedExecutor);
    const owner = organizationOwner(actor.organization);
    const clients = yield* executor.oauthClients.list({ owner });
    const policies = new Map(
      (yield* oauthClientAccesses(
        clients.map((client) => client.id),
        actor,
      )).map((access) => [access.client, access]),
    );
    const providers = new Map<ProviderId, string>();
    for (const app of yield* executor.apps.list({ owner }))
      for (const need of accountNeeds(app))
        if (Object.values(need.definition.auth).some(signsInWithClient))
          providers.set(need.provider, need.definition.name);
    const resolved = yield* Effect.forEach(
      [...providers],
      ([id, name]) =>
        executor.oauthClients.issuers({ provider: id }).pipe(
          Effect.map((methods) => ({ id, name, issuers: methods.map((method) => method.issuer) })),
          Effect.catch(() =>
            Effect.succeed({ id, name, issuers: [] as Array<typeof HttpUrl.Type> }),
          ),
        ),
      { concurrency: 4 },
    );
    const services = new Map<
      typeof HttpUrl.Type,
      Array<{ readonly id: ProviderId; readonly name: string }>
    >();
    for (const provider of resolved)
      for (const issuer of new Set(provider.issuers))
        services.set(issuer, [
          ...(services.get(issuer) ?? []),
          { id: provider.id, name: provider.name },
        ]);
    return {
      clients: clients.flatMap((client) => {
        const access = policies.get(client.id);
        return access === undefined ? [] : [{ client, access }];
      }),
      services: [...services].flatMap(([issuer, list]) => {
        const sorted = list.toSorted((a, b) => a.name.localeCompare(b.name));
        const [first, ...rest] = sorted;
        return first === undefined ? [] : [{ issuer, providers: [first, ...rest] as const }];
      }),
      unresolved: resolved
        .filter((provider) => provider.issuers.length === 0)
        .map(({ id, name }) => ({ id, name })),
      redirectUri,
    };
  });

export const registerOAuthClient = ({
  audience = { kind: "everyone" },
  ...input
}: Omit<Parameters<Executor["oauthClients"]["register"]>[0], "owner"> & {
  readonly audience?: typeof AppAudience.Type | undefined;
}) =>
  Effect.gen(function* () {
    const actor = yield* administrator;
    if (audience.kind === "groups")
      yield* requireGroupSharing(
        yield* policyDatabase,
        actor.organization,
        actor.user,
        audience.groups,
      );
    const executor = yield* Effect.flatten(HostedExecutor);
    const client = yield* executor.oauthClients
      .register({ ...input, owner: organizationOwner(actor.organization) })
      .pipe(oauthClientAudience(audience));
    const access = yield* requireOAuthClientAccessAs(actor, client.id, "manage");
    return { client, access };
  }).pipe(
    Effect.catchTags({ SqlError: () => new StorageError(), SchemaError: () => new StorageError() }),
    audited("provider_oauth_client.create", {
      kind: "provider_oauth_client",
      id: ({ client }) => client.id,
    }),
  );

export const removeOAuthClient = (client: OAuthClientId) =>
  Effect.gen(function* () {
    const actor = yield* administrator;
    const executor = yield* Effect.flatten(HostedExecutor);
    const access = yield* requireOAuthClientAccessAs(actor, client, "manage");
    const removed = yield* executor.oauthClients.remove({
      owner: organizationOwner(actor.organization),
      client: access.client,
    });
    return { removed, client: access.client };
  }).pipe(
    audited("provider_oauth_client.delete", {
      kind: "provider_oauth_client",
      id: ({ client }) => client,
    }),
    Effect.map(({ removed }) => removed),
  );

const sameAudience = (a: typeof AppAudience.Type, b: typeof AppAudience.Type) =>
  a.kind === "groups" && b.kind === "groups"
    ? [...a.groups].sort().join("\n") === [...b.groups].sort().join("\n")
    : a.kind === b.kind;

export const updateOAuthClient = (
  client: OAuthClientId,
  {
    audience,
    revision,
    ...details
  }: Omit<Parameters<Executor["oauthClients"]["update"]>[0], "owner" | "client"> & {
    readonly audience?: typeof AppAudience.Type | undefined;
    readonly revision: typeof AccessRevision.Type;
  },
) =>
  Effect.gen(function* () {
    const sql = yield* policyDatabase;
    const actor = yield* administrator;
    const executor = yield* Effect.flatten(HostedExecutor);
    const owner = organizationOwner(actor.organization);
    return yield* executor[StorageHost].transaction(
      Effect.gen(function* () {
        yield* sql`select client_id from hosted_oauth_client_access
      where client_id = ${client} and organization_id = ${actor.organization} for update`;
        const access = yield* requireOAuthClientAccessAs(actor, client, "manage");
        const current = yield* executor.oauthClients.get({ owner, client });
        if (current.source !== "manual") return yield* new OAuthClientNotEditable({ client });
        if (access.revision !== revision) return yield* new AccessConflict({ reason: "changed" });
        const audienceChanged = audience !== undefined && !sameAudience(access.audience, audience);
        const credentialsChanged =
          (details.clientId !== undefined && details.clientId !== current.clientId) ||
          details.clientSecret !== undefined;
        if (audienceChanged) {
          if (audience.kind === "private" && access.creator === null)
            return yield* new AccessConflict({ reason: "creator_unavailable" });
          if (audience.kind === "groups")
            yield* requireGroupSharing(sql, actor.organization, actor.user, audience.groups);
          yield* sql`update hosted_oauth_client_access set audience = ${audience.kind}
        where client_id = ${client} and organization_id = ${actor.organization}`;
          yield* sql`delete from hosted_oauth_client_groups where client_id = ${client}`;
          if (audience.kind === "groups")
            for (const group of audience.groups)
              yield* sql`insert into hosted_oauth_client_groups (organization_id, client_id, group_id) values (${actor.organization}, ${client}, ${group})`;
        }
        const updated = credentialsChanged
          ? yield* executor.oauthClients.update({ ...details, owner, client })
          : current;
        if (audienceChanged || credentialsChanged)
          yield* sql`update hosted_oauth_client_access set revision = gen_random_uuid()::text
        where client_id = ${client} and organization_id = ${actor.organization}`;
        return {
          client: updated,
          access: yield* requireOAuthClientAccessAs(actor, client, "manage"),
        };
      }),
    );
  }).pipe(
    Effect.catchTags({ SqlError: () => new StorageError(), SchemaError: () => new StorageError() }),
  );

export const usableOAuthClients = (
  executor: Executor,
  owner: OwnerId,
  actor: ResourceAuthority,
  issuer: typeof HttpUrl.Type,
) =>
  Effect.gen(function* () {
    const clients = (yield* executor.oauthClients.list({ owner, issuer })).filter(
      (client) => client.source === "manual",
    );
    const usable = new Set(
      (yield* oauthClientAccesses(
        clients.map((client) => client.id),
        actor,
      ))
        .filter((access) => access.canUse)
        .map((access) => access.client),
    );
    return clients.filter((client): client is OAuthClient => usable.has(client.id));
  });

export const connectionClient = (
  executor: Executor,
  owner: OwnerId,
  input: { readonly client?: OAuthClientSelection | undefined },
) =>
  Effect.gen(function* () {
    const selected = input.client;
    if (selected === undefined || !Schema.is(OAuthClientReference)(selected)) return selected;
    yield* requireOAuthClientAccessAs(yield* currentResourceAuthority, selected.id, "use");
    const client = yield* executor.oauthClients.get({ owner, client: selected.id });
    return { id: client.id };
  });

export const hostedOAuthClientHandlers = HttpApiBuilder.group(
  HostedApi,
  "oauthClients",
  (handlers) =>
    Effect.gen(function* () {
      const redirectUri = accountOAuthRedirectUri(yield* SessionAuthentication);
      return handlers
        .handle("list", () => oauthClientDirectory(redirectUri))
        .handle("register", ({ payload }) => registerOAuthClient(payload))
        .handle("remove", ({ params }) => removeOAuthClient(params.client))
        .handle("update", ({ params, payload }) => updateOAuthClient(params.client, payload));
    }),
);
