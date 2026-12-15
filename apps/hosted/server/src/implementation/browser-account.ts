import {
  AccountId,
  AppId,
  sourceFilesEqual,
  StorageError,
  StorageHost,
  type App,
  type AppCopyOrigin,
  type Executor,
  type OwnerId,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { Effect, Option, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { ApiKeyId, browserManagedKeyName } from "../contracts/api-keys.ts";
import { CurrentUserId } from "../contracts/auth.ts";
import { OrganizationId, organizationOwner } from "../contracts/organization.ts";
import { managedAccountKeyWithId } from "./api-key-tokens.ts";
import { addLink } from "./app-accounts.ts";
import { managedKeyEligible } from "./managed-key-eligibility.ts";
import { organizationAppCreation, personalAccountCreation } from "./resource-lifecycle.ts";

const BROWSER_ACCOUNT_LABEL = "Your Executor Browser access";

const ExistingAccountRow = Schema.Struct({
  id: AccountId,
});

const LinkedAccountRow = Schema.Struct({
  account: AccountId,
});

const BrowserDefaultsRow = Schema.Struct({
  installed: Schema.Boolean,
  app: Schema.NullOr(AppId),
});

const TrackedBrowserAccount = Schema.Struct({
  account: AccountId,
  keyId: ApiKeyId,
});

const TrackedBrowserAccountsRow = Schema.Struct({
  accounts: Schema.Record(Schema.String, TrackedBrowserAccount),
});

const verifyExpectedSource = (
  executor: Executor,
  owner: OwnerId,
  appId: AppId,
  expectedFiles: SourceFiles,
): Effect.Effect<boolean> =>
  executor.apps.source({ owner, app: appId }).pipe(
    Effect.map((installedSource) => sourceFilesEqual(installedSource.files, expectedFiles)),
    Effect.catch(() => Effect.succeed(false)),
  );

const isApiKeyActive = (
  sql: SqlClient.SqlClient,
  keyId: typeof ApiKeyId.Type,
  userId: string,
): Effect.Effect<boolean, StorageError> =>
  sql`select 1 from apikey
    where id = ${keyId}
      and "referenceId" = ${userId}
      and enabled = true
      and (metadata::jsonb ->> 'browserMcp') = 'true'
      and ("expiresAt" is null or "expiresAt" > now())
    limit 1`.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.mapError(() => new StorageError()),
  );

const saveTrackedBrowserAccount = (
  sql: SqlClient.SqlClient,
  organization: OrganizationId,
  user: string,
  entry: { readonly account: AccountId; readonly keyId: typeof ApiKeyId.Type },
): Effect.Effect<void, StorageError> =>
  sql`update "organization" set metadata = jsonb_set(
    coalesce(metadata::jsonb, '{}'::jsonb),
    '{browserKeyAccounts}',
    coalesce(metadata::jsonb -> 'browserKeyAccounts', '{}'::jsonb)
      || jsonb_build_object(${user}::text, jsonb_build_object('account', ${entry.account}::text, 'keyId', ${entry.keyId}::text))
  )::text where id = ${organization}`.pipe(
    Effect.asVoid,
    Effect.mapError(() => new StorageError()),
  );

export const recordBrowserAppInstalled = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  owner: OwnerId,
  appId: AppId,
): Effect.Effect<boolean, StorageError> =>
  Effect.gen(function* () {
    if (!owner.startsWith("organization:")) return false;
    const organization = Option.getOrUndefined(
      Schema.decodeUnknownOption(OrganizationId)(owner.slice("organization:".length)),
    );
    if (organization === undefined) return false;
    return yield* executor[StorageHost]
      .transaction(
        Effect.gen(function* () {
          yield* sql`select pg_advisory_xact_lock(hashtextextended(${`browser-app-defaults:${organization}`}, 0))`.pipe(
            Effect.mapError(() => new StorageError()),
          );
          yield* sql`update "organization" set metadata = jsonb_set(
            coalesce(metadata::jsonb, '{}'::jsonb), '{browserAppDefaults}',
            jsonb_build_object('installed', true, 'app', ${appId}::text)
          )::text where id = ${organization}`.pipe(Effect.mapError(() => new StorageError()));
          return true;
        }),
      )
      .pipe(Effect.uninterruptible);
  });

export const autoLinkBrowserAppAccount = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  owner: OwnerId,
  app: App,
  options?: {
    readonly expectedFiles?: SourceFiles;
    readonly requireVerifiedEmail?: boolean;
  },
): Effect.Effect<boolean, StorageError> =>
  Effect.gen(function* () {
    const user = yield* CurrentUserId;
    if (user === undefined || !owner.startsWith("organization:")) return false;
    const organization = Option.getOrUndefined(
      Schema.decodeUnknownOption(OrganizationId)(owner.slice("organization:".length)),
    );
    if (organization === undefined) return false;
    const requirement = app.requirements.accounts.service;
    if (requirement === undefined) return false;

    if (
      options?.expectedFiles !== undefined &&
      !(yield* verifyExpectedSource(executor, owner, app.id, options.expectedFiles))
    ) {
      return false;
    }

    const requireVerifiedEmail = options?.requireVerifiedEmail ?? false;

    return yield* executor[StorageHost]
      .transaction(
        Effect.gen(function* () {
          yield* sql`select pg_advisory_xact_lock(hashtextextended(${`browser-app-link:${app.id}:${user}`}, 0))`.pipe(
            Effect.mapError(() => new StorageError()),
          );

          const orgRows = yield* sql`select
            coalesce(metadata::jsonb -> 'browserKeyAccounts', '{}'::jsonb) as accounts
            from "organization" where id = ${organization} for no key update`.pipe(
            Effect.mapError(() => new StorageError()),
          );
          const trackedMap =
            Option.getOrUndefined(
              Schema.decodeUnknownOption(Schema.Array(TrackedBrowserAccountsRow))(orgRows),
            )?.[0]?.accounts ?? {};
          const tracked = Object.hasOwn(trackedMap, user) ? trackedMap[user] : undefined;

          const linkedRows = yield* sql`select l.account
            from hosted_app_account_links l
            join executor_accounts a on a.id = l.account and a.owner = ${owner}
            where l.app = ${app.id}
              and l.requirement = 'service'
              and l.subject = ${user}
            order by l.created_at, l.account
            limit 1`.pipe(Effect.mapError(() => new StorageError()));
          const existingLink = Option.getOrUndefined(
            Schema.decodeUnknownOption(Schema.Array(LinkedAccountRow))(linkedRows),
          )?.[0];

          const rotateTrackedAccount = (
            accountId: AccountId,
            previousKeyId?: typeof ApiKeyId.Type,
          ) =>
            Effect.gen(function* () {
              if (!(yield* managedKeyEligible(sql, organization, user, requireVerifiedEmail))) {
                return false;
              }
              const minted = yield* managedAccountKeyWithId(organization, user, {
                name: browserManagedKeyName,
                browserMcp: true,
              }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
              const mintedId = ApiKeyId.make(minted.id);
              yield* executor.managedAccounts
                .replaceCredentials({
                  owner,
                  account: accountId,
                  fields: Redacted.make({ token: Redacted.value(minted.token), organization }),
                })
                .pipe(Effect.mapError(() => new StorageError()));
              yield* saveTrackedBrowserAccount(sql, organization, user, {
                account: accountId,
                keyId: mintedId,
              });
              if (previousKeyId !== undefined && previousKeyId !== mintedId) {
                yield* sql`update apikey set enabled = false, "updatedAt" = now()
                  where id = ${previousKeyId} and "referenceId" = ${user}`.pipe(
                  Effect.mapError(() => new StorageError()),
                );
              }
              return true;
            });

          if (existingLink !== undefined) {
            if (tracked === undefined || existingLink.account !== tracked.account) {
              return true;
            }
            if (yield* isApiKeyActive(sql, tracked.keyId, user)) {
              return true;
            }
            return yield* rotateTrackedAccount(tracked.account, tracked.keyId);
          }

          let accountId: AccountId | undefined;
          let deadTrackedAccountId: AccountId | undefined;

          if (tracked !== undefined) {
            const trackedRows = yield* sql`select a.id
              from executor_accounts a
              join hosted_account_access h on h.account_id = a.id
              where a.id = ${tracked.account}
                and a.owner = ${owner}
                and a.provider = ${requirement.provider}
                and h.organization_id = ${organization}
                and h.kind = 'personal'
                and h.personal_user_id = ${user}
              limit 1`.pipe(Effect.mapError(() => new StorageError()));
            const trackedExists = Option.getOrUndefined(
              Schema.decodeUnknownOption(Schema.Array(ExistingAccountRow))(trackedRows),
            )?.[0];
            if (trackedExists !== undefined) {
              if (yield* isApiKeyActive(sql, tracked.keyId, user)) {
                accountId = trackedExists.id;
              } else if (yield* rotateTrackedAccount(trackedExists.id, tracked.keyId)) {
                accountId = trackedExists.id;
              } else {
                deadTrackedAccountId = trackedExists.id;
              }
            } else {
              yield* sql`update apikey set enabled = false, "updatedAt" = now()
                where id = ${tracked.keyId} and "referenceId" = ${user}`.pipe(
                Effect.mapError(() => new StorageError()),
              );
            }
          }

          if (accountId === undefined) {
            const existingRows = yield* sql`select a.id
              from executor_accounts a
              join hosted_account_access h on h.account_id = a.id
              where a.owner = ${owner}
                and a.provider = ${requirement.provider}
                and h.organization_id = ${organization}
                and h.kind = 'personal'
                and h.personal_user_id = ${user}
              order by a.created_at, a.id`.pipe(Effect.mapError(() => new StorageError()));
            const existing = Option.getOrUndefined(
              Schema.decodeUnknownOption(Schema.Array(ExistingAccountRow))(existingRows),
            )?.find((row) => row.id !== deadTrackedAccountId);
            if (existing !== undefined) {
              accountId = existing.id;
            }
          }

          if (accountId === undefined) {
            if (!(yield* managedKeyEligible(sql, organization, user, requireVerifiedEmail))) {
              return false;
            }
            const minted = yield* managedAccountKeyWithId(organization, user, {
              name: browserManagedKeyName,
              browserMcp: true,
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
            const created = yield* executor.managedAccounts
              .add({
                owner,
                provider: requirement.provider,
                method: "apiKey",
                label: BROWSER_ACCOUNT_LABEL,
                fields: Redacted.make({ token: Redacted.value(minted.token), organization }),
              })
              .pipe(
                personalAccountCreation(user),
                Effect.mapError(() => new StorageError()),
              );
            yield* saveTrackedBrowserAccount(sql, organization, user, {
              account: created.id,
              keyId: ApiKeyId.make(minted.id),
            });
            accountId = created.id;
          }

          yield* addLink(sql, executor.webhooks, {
            app: app.id,
            requirement: "service",
            account: accountId,
            subject: user,
            linkedBy: user,
          }).pipe(
            Effect.catchTags({
              RequirementMismatch: () => new StorageError(),
              AccountNotFound: () => new StorageError(),
            }),
          );
          return true;
        }),
      )
      .pipe(Effect.uninterruptible);
  });

const hasPersonalAccount = (
  sql: SqlClient.SqlClient,
  owner: OwnerId,
  organization: OrganizationId,
  user: string,
  provider: string,
): Effect.Effect<boolean, StorageError> =>
  Effect.gen(function* () {
    const rows = yield* sql`select a.id
      from executor_accounts a
      join hosted_account_access h on h.account_id = a.id
      where a.owner = ${owner}
        and a.provider = ${provider}
        and h.organization_id = ${organization}
        and h.kind = 'personal'
        and h.personal_user_id = ${user}
      limit 1`.pipe(Effect.mapError(() => new StorageError()));
    return (
      Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.Array(ExistingAccountRow))(rows),
      )?.[0] !== undefined
    );
  });

export const ensureBrowserAppInstalledAndLinked = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  input: {
    readonly organizationId: string;
    readonly userId: string;
    readonly prepareSource: Effect.Effect<
      { readonly files: SourceFiles; readonly origin: AppCopyOrigin },
      unknown
    >;
  },
  requireVerifiedEmail = false,
): Effect.Effect<boolean, StorageError> =>
  Effect.gen(function* () {
    const organization = Option.getOrUndefined(
      Schema.decodeUnknownOption(OrganizationId)(input.organizationId),
    );
    if (organization === undefined) return false;
    const owner = organizationOwner(organization);

    const rows = yield* sql`select
      coalesce((metadata::jsonb -> 'browserAppDefaults' ->> 'installed')::boolean, false) as installed,
      metadata::jsonb -> 'browserAppDefaults' ->> 'app' as app,
      coalesce(metadata::jsonb -> 'browserKeyAccounts', '{}'::jsonb) as accounts
      from "organization" where id = ${organization}`.pipe(
      Effect.mapError(() => new StorageError()),
    );
    const state = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Array(BrowserDefaultsRow))(rows),
    )?.[0];
    if (state === undefined) return false;

    let app: App | undefined;
    if (state.installed) {
      if (state.app === null) return false;
      app = yield* executor.apps.get({ owner, app: state.app }).pipe(
        Effect.catchTag("AppNotFound", () => Effect.succeed(undefined)),
        Effect.mapError(() => new StorageError()),
      );
      if (app === undefined) return false;
      const linkedRows = yield* sql`select l.account
        from hosted_app_account_links l
        join executor_accounts a on a.id = l.account and a.owner = ${owner}
        where l.app = ${state.app}
          and l.requirement = 'service'
          and l.subject = ${input.userId}
        order by l.created_at, l.account
        limit 1`.pipe(Effect.mapError(() => new StorageError()));
      const existingLink = Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.Array(LinkedAccountRow))(linkedRows),
      )?.[0];
      if (existingLink !== undefined) {
        const trackedMap =
          Option.getOrUndefined(
            Schema.decodeUnknownOption(Schema.Array(TrackedBrowserAccountsRow))(rows),
          )?.[0]?.accounts ?? {};
        const tracked = Object.hasOwn(trackedMap, input.userId)
          ? trackedMap[input.userId]
          : undefined;
        const linkHealthy =
          tracked === undefined ||
          existingLink.account !== tracked.account ||
          (yield* isApiKeyActive(sql, tracked.keyId, input.userId));
        if (linkHealthy) return true;
      }
      const provider = app.requirements.accounts.service?.provider;
      if (provider === undefined) return false;
      if (
        !(yield* managedKeyEligible(sql, organization, input.userId, requireVerifiedEmail)) &&
        !(yield* hasPersonalAccount(sql, owner, organization, input.userId, provider))
      ) {
        return false;
      }
    } else if (
      !(yield* managedKeyEligible(sql, organization, input.userId, requireVerifiedEmail))
    ) {
      return false;
    }

    const prepared = yield* input.prepareSource.pipe(Effect.mapError(() => new StorageError()));

    if (!state.installed) {
      app = yield* executor[StorageHost]
        .transaction(
          Effect.gen(function* () {
            yield* sql`select pg_advisory_xact_lock(hashtextextended(${`browser-app-defaults:${organization}`}, 0))`.pipe(
              Effect.mapError(() => new StorageError()),
            );
            const lockedRows = yield* sql`select
              coalesce((metadata::jsonb -> 'browserAppDefaults' ->> 'installed')::boolean, false) as installed,
              metadata::jsonb -> 'browserAppDefaults' ->> 'app' as app
              from "organization" where id = ${organization} for no key update`.pipe(
              Effect.mapError(() => new StorageError()),
            );
            const locked = Option.getOrUndefined(
              Schema.decodeUnknownOption(Schema.Array(BrowserDefaultsRow))(lockedRows),
            )?.[0];
            if (locked === undefined) return undefined;
            if (locked.installed) {
              if (locked.app === null) return undefined;
              return yield* executor.apps.get({ owner, app: locked.app }).pipe(
                Effect.catchTag("AppNotFound", () => Effect.succeed(undefined)),
                Effect.mapError(() => new StorageError()),
              );
            }
            const copied = yield* executor.apps
              .copy({
                from: {
                  files: prepared.files,
                  origin: prepared.origin,
                  activation: "deploy",
                },
                owner,
                name: "Executor Browser",
              })
              .pipe(
                organizationAppCreation,
                Effect.catchTags({
                  AppNameTaken: () => Effect.succeed(undefined),
                  AppSlugTaken: () => Effect.succeed(undefined),
                }),
                Effect.mapError(() => new StorageError()),
              );
            if (copied !== undefined) {
              yield* sql`update "organization" set metadata = jsonb_set(
                coalesce(metadata::jsonb, '{}'::jsonb), '{browserAppDefaults}',
                jsonb_build_object('installed', true, 'app', ${copied.id}::text)
              )::text where id = ${organization}`.pipe(Effect.mapError(() => new StorageError()));
            }
            return copied;
          }),
        )
        .pipe(Effect.uninterruptible);
    }

    if (app === undefined) return false;
    return yield* autoLinkBrowserAppAccount(executor, sql, owner, app, {
      expectedFiles: prepared.files,
      requireVerifiedEmail,
    }).pipe(Effect.provideService(CurrentUserId, input.userId));
  });
