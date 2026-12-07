import { organizationAppCreation, personalAccountCreation } from "./resource-lifecycle.ts";
import type { HostedApiDocument } from "../contracts/api.ts";
import { managedAccountKey } from "./api-keys.ts";
import { managedKeyEligible } from "./managed-key-eligibility.ts";
import { sourceFilesEqual } from "@executor-js/sdk/core";
import {
  AccountId,
  AppId,
  StorageError,
  StorageHost,
  type Executor,
  type OwnerId,
} from "@executor-js/sdk/core";
import { Data, Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  OrganizationDefaults,
  OrganizationDefaultsPending,
} from "../contracts/organization-defaults.ts";
import { CurrentUserId } from "../contracts/auth.ts";
import { organizationOwner } from "../contracts/organization.ts";
import { ScheduleWakeup } from "../contracts/schedules.ts";
import { addLink, removeLink } from "./app-accounts.ts";
import { executorCopyOrigin } from "./executor-catalog-entry.ts";

const executorApp = Effect.promise(() => import("./executor-app.ts"));

const State = Schema.Struct({
  initialized: Schema.Boolean,
  app: Schema.NullOr(AppId),
  deployment: Schema.NullOr(Schema.String),
  accounts: Schema.Record(Schema.String, AccountId),
});
const Accounts = Schema.Struct({
  deployment: Schema.NullOr(Schema.String),
  accounts: Schema.Record(Schema.String, AccountId),
});

class ManagedKeyUnfit extends Data.TaggedError("ManagedKeyUnfit") {}

const recordedAccount = (accounts: Readonly<Record<string, AccountId>>, user: string) =>
  Object.hasOwn(accounts, user) ? accounts[user] : undefined;

export const organizationDefaults = (
  executor: Executor,
  resourceOrigin: string,
  document: Effect.Effect<HostedApiDocument>,
  requireVerifiedEmail = true,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const outgrown = (owner: OwnerId, app: AppId, account: AccountId, deployment: string | null) =>
      Effect.gen(function* () {
        const current = yield* executor.apps.get({ owner, app });
        const requirement = current.requirements.accounts.service;
        if (requirement === undefined || current.activeVersion !== deployment) return false;
        const held = yield* sql`select provider from executor_accounts
          where id = ${account} and owner = ${owner}`;
        return held.length === 1 && held[0]?.provider !== requirement.provider;
      }).pipe(
        Effect.catchTags({
          AppNotFound: () => Effect.succeed(false),
          SqlError: () => Effect.fail(new StorageError()),
        }),
      );
    const linkedElsewhere = (account: AccountId, app: AppId, user: string) =>
      Effect.gen(function* () {
        const hosted = yield* sql`select 1 from hosted_app_account_links
          where account = ${account} and not (app = ${app} and subject is not distinct from ${user})
          limit 1`;
        if (hosted.length > 0) return true;
        const [store] =
          yield* sql`select to_regclass('apps_host_account_links') is not null as present`;
        if (store?.present !== true) return false;
        const agent =
          yield* sql`select 1 from apps_host_account_links where account = ${account} limit 1`;
        return agent.length > 0;
      }).pipe(Effect.mapError(() => new StorageError()));
    return OrganizationDefaults.of((organization, user) => {
      let intent = false;
      return Effect.gen(function* () {
        const rows = yield* sql`select
          coalesce((metadata::jsonb -> 'executorDefaults' ->> 'installed')::boolean, false) as initialized,
          metadata::jsonb -> 'executorDefaults' ->> 'app' as app,
          metadata::jsonb -> 'executorDefaults' ->> 'deployment' as deployment,
          coalesce(metadata::jsonb -> 'executorKeyAccounts', '{}'::jsonb) as accounts
          from "organization" where id = ${organization}`.pipe(
          Effect.mapError(() => new StorageError()),
        );
        if (rows.length !== 1) return;
        const state = yield* Schema.decodeUnknownEffect(State)(rows[0]).pipe(
          Effect.mapError(() => new StorageError()),
        );
        if (state.initialized && user === undefined) return;
        if (!state.initialized && user !== undefined)
          return yield* new OrganizationDefaultsPending();
        const owner = organizationOwner(organization);
        if (!state.initialized) {
          const { defaultExecutorAppSource } = yield* executorApp;
          const source = yield* defaultExecutorAppSource(resourceOrigin, yield* document);
          const existing = (yield* executor.apps.list({ owner, name: "Executor" }))[0];
          if (existing === undefined) {
            yield* executor.apps
              .copy({
                from: {
                  files: source.files,
                  origin: executorCopyOrigin(resourceOrigin),
                  activation: "deploy",
                },
                owner,
                name: "Executor",
              })
              .pipe(
                organizationAppCreation,
                Effect.catchTags({
                  AppNameTaken: () => Effect.void,
                  AppSlugTaken: () => Effect.void,
                  RegistryError: Effect.die,
                  VersionNotFound: Effect.die,
                  AppNotDeployed: Effect.die,
                  AppHostUnavailable: Effect.die,
                  DeployLimitReached: Effect.die,
                }),
              );
          }
          const installed = (yield* executor.apps.list({ owner, name: "Executor" }))[0];
          if (installed === undefined) return yield* new StorageError();
          const installedSource = yield* executor.apps.source({ owner, app: installed.id });
          const approved = sourceFilesEqual(installedSource.files, source.files)
            ? installedSource.id
            : null;
          yield* sql`update "organization" set metadata = jsonb_set(
            coalesce(metadata::jsonb, '{}'::jsonb), '{executorDefaults}',
            jsonb_build_object('installed', true, 'app', ${installed.id}::text, 'deployment', ${approved}::text)
          )::text where id = ${organization}
            and not coalesce((metadata::jsonb -> 'executorDefaults' ->> 'installed')::boolean, false)`.pipe(
            Effect.mapError(() => new StorageError()),
          );
        }
        if (user === undefined) return;
        const recorded = recordedAccount(state.accounts, user.userId);
        const app =
          state.app === null
            ? (yield* executor.apps.list({ owner, name: "Executor" }))[0]
            : yield* executor.apps
                .get({ owner, app: state.app })
                .pipe(Effect.catchTag("AppNotFound", () => Effect.succeed(undefined)));
        if (app === undefined) return;
        if (recorded !== undefined && !(yield* outgrown(owner, app.id, recorded, state.deployment)))
          return;
        let replaced: AccountId | undefined;
        yield* executor[StorageHost]
          .transaction(
            Effect.gen(function* () {
              const rows =
                yield* sql`select metadata::jsonb -> 'executorDefaults' ->> 'deployment' as deployment,
            coalesce(metadata::jsonb -> 'executorKeyAccounts', '{}'::jsonb) as accounts
            from "organization" where id = ${organization} for no key update`.pipe(
                  Effect.mapError(() => new StorageError()),
                );
              if (rows.length !== 1) return;
              const state = yield* Schema.decodeUnknownEffect(Accounts)(rows[0]).pipe(
                Effect.mapError(() => new StorageError()),
              );
              if (recordedAccount(state.accounts, user.userId) !== recorded) return;
              yield* sql`select pg_advisory_xact_lock(hashtextextended(${`executor-defaults:${app.id}`}, 0))`.pipe(
                Effect.mapError(() => new StorageError()),
              );
              if (
                recorded !== undefined &&
                !(yield* outgrown(owner, app.id, recorded, state.deployment))
              )
                return;
              const requirement = (yield* executor.apps.get({ owner, app: app.id })).requirements
                .accounts.service;
              if (requirement === undefined) return;
              if (
                !(yield* managedKeyEligible(sql, organization, user.userId, requireVerifiedEmail))
              )
                return;
              if (recorded !== undefined) {
                const selected = yield* sql`select 1 from hosted_app_account_links
                  where app = ${app.id} and requirement = 'service'
                    and subject = ${user.userId} and account = ${recorded}`.pipe(
                  Effect.mapError(() => new StorageError()),
                );
                if (selected.length === 0) return;
                if (yield* linkedElsewhere(recorded, app.id, user.userId))
                  return yield* Effect.logWarning(
                    "The managed Executor key no longer fits the Executor app, and it is linked elsewhere too, so it was kept; reconnect the Executor app's account",
                    recorded,
                  );
              }
              if (recorded !== undefined)
                yield* sql`delete from apikey where "referenceId" = ${user.userId}
                  and metadata::jsonb ->> 'executorApp' = 'true'
                  and metadata::jsonb ->> 'organization' = ${organization}`.pipe(
                  Effect.mapError(() => new StorageError()),
                );
              if (recorded !== undefined) {
                yield* removeLink(sql, executor.webhooks, {
                  app: app.id,
                  requirement: "service",
                  account: recorded,
                  subject: user.userId,
                });
              }
              const token = yield* managedAccountKey(organization, user.userId).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
              );
              const added = executor.managedAccounts
                .add({
                  owner,
                  provider: requirement.provider,
                  method: "apiKey",
                  label: "Your Executor access",
                  fields: Redacted.make({ token: Redacted.value(token), organization }),
                })
                .pipe(personalAccountCreation(user.userId));
              const account = yield* recorded === undefined
                ? added
                : added.pipe(
                    Effect.catchTags({
                      AuthMethodInvalid: () => new ManagedKeyUnfit(),
                      AccountFieldsInvalid: () => new ManagedKeyUnfit(),
                    }),
                  );
              if (
                yield* addLink(sql, executor.webhooks, {
                  app: app.id,
                  requirement: "service",
                  account: account.id,
                  subject: user.userId,
                  linkedBy: user.userId,
                }).pipe(
                  Effect.catchTags({
                    RequirementMismatch: () => new StorageError(),
                    AccountNotFound: () => new StorageError(),
                  }),
                )
              )
                intent = true;
              const accounts = JSON.stringify({ ...state.accounts, [user.userId]: account.id });
              yield* sql`update "organization" set metadata = (jsonb_set(
            coalesce(metadata::jsonb, '{}'::jsonb), '{executorKeyAccounts}', ${accounts}::jsonb
          ) #- array['executorKeyGenerations', ${user.userId}::text])::text
          where id = ${organization}`.pipe(Effect.mapError(() => new StorageError()));
              replaced = recorded;
            }),
          )
          .pipe(
            Effect.uninterruptible,
            Effect.catchTag("ManagedKeyUnfit", () => Effect.void),
          );
        if (replaced !== undefined)
          yield* executor.accounts.remove({ owner, account: replaced }).pipe(
            Effect.provideService(CurrentUserId, user.userId),
            Effect.catch((error) =>
              Effect.logWarning("The replaced managed Executor account was not removed", error),
            ),
          );
      }).pipe(
        Effect.scoped,
        Effect.ensuring(
          Effect.suspend(() => (intent ? Effect.flatten(ScheduleWakeup) : Effect.void)),
        ),
      );
    });
  });
