import { GrantPolicy, grantEventAccess } from "@executor-js/mcp-auth";
import { ConnectionPolicy, connectionGrantPolicy } from "@executor-js/mcp-auth/connections";
import {
  EventAccessRevoked,
  EventNotVisible,
  StorageError,
  type EventDeliveryAuthority,
} from "@executor-js/sdk/core";
import { Clock, Effect, Option, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { GroupDatabase } from "../contracts/groups.ts";
import { OrganizationId, organizationOwner } from "../contracts/organization.ts";
import { patGrantOf } from "./pat-grants.ts";
import { ownedAccountIds, resourceAuthorityForApp } from "./resource-policy.ts";

const GrantRow = Schema.Struct({
  userId: Schema.String,
  resource: Schema.String,
  policy: Schema.String,
  revoked: Schema.Boolean,
  connection: Schema.NullOr(Schema.String),
  connectionPolicy: Schema.NullOr(Schema.String),
  connectionRevoked: Schema.NullOr(Schema.Boolean),
  connectionUser: Schema.NullOr(Schema.String),
  connectionResource: Schema.NullOr(Schema.String),
});
const KeyRow = Schema.Struct({
  userId: Schema.String,
  usable: Schema.Boolean,
  expiresAt: Schema.NullOr(Schema.Number),
});

const grantStanding = (sql: SqlClient.SqlClient, id: string) =>
  Effect.gen(function* () {
    const pat = patGrantOf(id);
    if (Option.isSome(pat)) {
      const rows = yield* sql`select "referenceId" as "userId",
          enabled is not false and remaining is null as usable,
          floor(extract(epoch from "expiresAt") * 1000)::float8 as "expiresAt"
        from apikey where id = ${pat.value.token}`;
      const key = Schema.decodeUnknownOption(KeyRow)(rows[0]);
      if (Option.isNone(key) || !key.value.usable) return Option.none();
      const expiresAt = key.value.expiresAt;
      if (expiresAt !== null && (yield* Clock.currentTimeMillis) > expiresAt) return Option.none();
      return Option.some({
        userId: key.value.userId,
        organization: pat.value.organization,
        policy: GrantPolicy.make({ kind: "all" }),
      });
    }
    const rows = yield* sql`select g."userId" as "userId", g.resource, g.policy, g.revoked,
        g.connection, mc.policy as "connectionPolicy", mc.revoked as "connectionRevoked",
        mc."userId" as "connectionUser", mc.resource as "connectionResource"
      from "mcpGrant" g left join "mcpConnection" mc on mc.id = g.connection
      where g.id = ${id}`;
    const grant = Schema.decodeUnknownOption(GrantRow)(rows[0]);
    if (Option.isNone(grant) || grant.value.revoked) return Option.none();
    const row = grant.value;
    const organization = Schema.decodeUnknownOption(OrganizationId)(row.resource);
    if (Option.isNone(organization)) return Option.none();
    const policy =
      row.connection === null
        ? Schema.decodeUnknownOption(Schema.fromJsonString(GrantPolicy))(row.policy)
        : row.connectionRevoked !== false ||
            row.connectionUser !== row.userId ||
            row.connectionResource !== row.resource
          ? Option.none()
          : Schema.decodeUnknownOption(Schema.fromJsonString(ConnectionPolicy))(
              row.connectionPolicy,
            ).pipe(Option.map(connectionGrantPolicy));
    return Option.map(policy, (policy) => ({
      userId: row.userId,
      organization: organization.value,
      policy,
    }));
  }).pipe(Effect.catchTag("SqlError", () => Effect.fail(new StorageError())));

export const hostedEventAuthority =
  (database: Effect.Effect<SqlClient.SqlClient, StorageError>) =>
  ({ subscription, app: source, event, accounts }: EventDeliveryAuthority) =>
    Effect.gen(function* () {
      const sql = yield* database;
      const standing = yield* grantStanding(sql, subscription.principal);
      if (
        Option.isNone(standing) ||
        standing.value.userId !== subscription.subject ||
        organizationOwner(standing.value.organization) !== subscription.owner
      )
        return yield* new EventAccessRevoked();
      const selected = subscription.app === null || subscription.event === null;
      const refused = () =>
        selected ? Effect.fail(new EventNotVisible()) : Effect.fail(new EventAccessRevoked());
      const access = grantEventAccess(standing.value.policy, source, event);
      if (access === undefined) return yield* refused();
      const { actor, access: app } = yield* resourceAuthorityForApp(
        standing.value.organization,
        standing.value.userId,
        source,
      ).pipe(
        Effect.catchTag(["OrganizationForbidden", "AppNotFound"], () =>
          Effect.fail(new EventAccessRevoked()),
        ),
      );
      if (!app.canUse) return yield* refused();
      const owned = yield* ownedAccountIds([...new Set(accounts)], actor);
      for (const account of accounts) if (!owned.has(account)) return yield* new EventNotVisible();
      return access;
    }).pipe(
      Effect.provideService(GroupDatabase, database.pipe(Effect.orDie)),
      Effect.withSpan("hosted.events.authorize"),
    );
