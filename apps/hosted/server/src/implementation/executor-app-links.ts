import type { AppId, OwnerId, VersionId } from "@executor-js/sdk/core";
import { AccountId, StorageError } from "@executor-js/sdk/core";
import { Context, Effect, Option, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { managedKeyName } from "../contracts/api-keys.ts";
import { CurrentUserId } from "../contracts/auth.ts";
import { OrganizationId } from "../contracts/organization.ts";
import { removeLink } from "./app-accounts.ts";

type VersionSource = { readonly kind: "person" } | { readonly kind: "executor" };
const VersionSource = Context.Reference<VersionSource>("hosted/ExecutorAppVersionSource", {
  defaultValue: () => ({ kind: "person" }),
});

export const suppliedByExecutor = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(VersionSource, { kind: "executor" }));

const Defaults = Schema.Struct({
  installed: Schema.NullOr(Schema.String),
  accounts: Schema.Record(Schema.String, AccountId),
});

const Links = Schema.Array(Schema.Struct({ requirement: Schema.String }));

export const runsInstalledVersion = (
  sql: SqlClient.SqlClient,
  organization: OrganizationId,
  app: AppId,
) =>
  sql`select 1 from "organization" o join executor_apps a on a.id = ${app}
    where o.id = ${organization}
      and o.metadata::jsonb -> 'executorDefaults' ->> 'deployment' = a.active_deployment`.pipe(
    Effect.map((rows) => rows.length === 1),
    Effect.mapError(() => new StorageError()),
  );

export const suppliedVersion = (
  sql: SqlClient.SqlClient,
  input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly version: VersionId;
  },
) =>
  sql`select 1 from "organization" o
    where 'organization:' || o.id = ${input.app.owner}
      and o.metadata::jsonb -> 'executorDefaults' ->> 'app' = ${input.app.id}
      and o.metadata::jsonb -> 'executorDefaults' ->> 'deployment' = ${input.version}`.pipe(
    Effect.map((rows) => rows.length === 1),
    Effect.mapError(() => new StorageError()),
  );

export const changedExecutorApp = (sql: SqlClient.SqlClient, app: AppId) =>
  sql`select 1 from executor_apps a join "organization" o on a.owner = 'organization:' || o.id
    where a.id = ${app}
      and o.metadata::jsonb -> 'executorDefaults' ->> 'app' = a.id
      and o.metadata::jsonb -> 'executorDefaults' ->> 'deployment' is distinct from a.active_deployment`.pipe(
    Effect.map((rows) => rows.length === 1),
    Effect.mapError(() => new StorageError()),
  );

const linkedElsewhere = (sql: SqlClient.SqlClient, account: AccountId) =>
  Effect.gen(function* () {
    const hosted =
      yield* sql`select 1 from hosted_app_account_links where account = ${account} limit 1`;
    if (hosted.length > 0) return true;
    const store = yield* sql`select 1 where to_regclass('apps_host_account_links') is not null`;
    if (store.length === 0) return false;
    const agents =
      yield* sql`select 1 from apps_host_account_links where account = ${account} limit 1`;
    return agents.length > 0;
  });

export const endManagedLinks = (
  sql: SqlClient.SqlClient,
  webhooks: Parameters<typeof removeLink>[1],
  input: {
    readonly organization: OrganizationId;
    readonly app: AppId;
    readonly accounts: Readonly<Record<string, AccountId>>;
    readonly users: ReadonlyArray<string>;
  },
) =>
  Effect.forEach(
    input.users,
    (user) =>
      Effect.gen(function* () {
        const account = input.accounts[user];
        if (account !== undefined) {
          const links = yield* Schema.decodeUnknownEffect(Links)(
            yield* sql`select requirement from hosted_app_account_links
              where app = ${input.app} and subject = ${user} and account = ${account}`,
          );
          for (const { requirement } of links)
            yield* removeLink(sql, webhooks, {
              app: input.app,
              requirement,
              subject: user,
              account,
            });
          if (yield* linkedElsewhere(sql, account)) return;
        }
        yield* sql`delete from apikey where "referenceId" = ${user} and name = ${managedKeyName}
          and metadata::jsonb ->> 'organization' = ${input.organization}
          and (metadata::jsonb -> 'executorApp' = 'true'::jsonb or exists (
            select 1 from executor_accounts a where a.id = ${account ?? null}
              and a.created_at between apikey."createdAt" - interval '1 minute'
                and apikey."createdAt" + interval '1 minute'))`;
      }),
    { discard: true },
  ).pipe(
    Effect.catchTags({ SqlError: () => new StorageError(), SchemaError: () => new StorageError() }),
  );

export const executorAppVersionActivating = (
  sql: SqlClient.SqlClient,
  webhooks: Parameters<typeof removeLink>[1],
  input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly from: VersionId | null;
    readonly to: VersionId;
  },
) =>
  Effect.gen(function* () {
    const organization = Option.getOrUndefined(
      Schema.decodeUnknownOption(OrganizationId)(input.app.owner.replace(/^organization:/, "")),
    );
    if (organization === undefined || !input.app.owner.startsWith("organization:")) return;
    const rows = yield* sql`select
        metadata::jsonb -> 'executorDefaults' ->> 'deployment' as installed,
        coalesce(metadata::jsonb -> 'executorKeyAccounts', '{}'::jsonb) as accounts
      from "organization" where id = ${organization}
        and metadata::jsonb -> 'executorDefaults' ->> 'app' = ${input.app.id}
      for no key update`;
    if (rows.length === 0) return;
    const state = yield* Schema.decodeUnknownEffect(Defaults)(rows[0]);
    if (input.to === state.installed) return;
    const source = yield* VersionSource;
    if (source.kind === "executor") {
      if (input.from === state.installed)
        yield* sql`update "organization" set metadata = jsonb_set(
            metadata::jsonb, '{executorDefaults,deployment}', to_jsonb(${input.to}::text)
          )::text where id = ${organization}`;
      return;
    }
    const person = yield* CurrentUserId;
    yield* endManagedLinks(sql, webhooks, {
      organization,
      app: input.app.id,
      accounts: state.accounts,
      users: Object.keys(state.accounts).filter((user) => user !== person),
    });
  }).pipe(
    Effect.catchTags({ SqlError: () => new StorageError(), SchemaError: () => new StorageError() }),
  );
