import {
  StorageError,
  aesGcmCredentials,
  appsPlatformOn,
  sourceFilesEqual,
  type AccountId,
  type AppId,
  type Executor,
} from "@executor-js/sdk/core";
import { Effect, Option, Redacted, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { linkAccount, scopeSubject } from "./app-accounts.ts";
import type { ServerConfig } from "../contracts/config.ts";
import { executorAppSource } from "./executor-app-source.ts";
import { executorAppOwner as owner } from "./owners.ts";

const ManagedFields = Schema.Struct({ baseUrl: Schema.String, apiKey: Schema.String });
const StoredCredentials = Schema.Struct({ encrypted: Schema.Uint8Array });

const credentialsMatch = (
  sql: SqlClient.SqlClient,
  config: ServerConfig,
  account: AccountId,
  fields: { readonly baseUrl: string; readonly apiKey: string },
) =>
  Effect.gen(function* () {
    const rows = yield* sql`select encrypted_credentials as encrypted from executor_accounts
      where id = ${account} and owner = ${owner}`;
    const stored = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Array(StoredCredentials))(rows),
    );
    const encrypted = stored?.[0]?.encrypted;
    if (encrypted === undefined) return false;
    const credentials = yield* aesGcmCredentials(config.encryptionKey, globalThis.crypto);
    const decoded = yield* credentials
      .decrypt(account, Redacted.make(encrypted))
      .pipe(Effect.option);
    if (Option.isNone(decoded)) return false;
    const saved = Schema.decodeUnknownOption(ManagedFields)(Redacted.value(decoded.value));
    return (
      Option.isSome(saved) &&
      saved.value.baseUrl === fields.baseUrl &&
      saved.value.apiKey === fields.apiKey
    );
  }).pipe(Effect.catch(() => Effect.succeed(false)));

const linked = (sql: SqlClient.SqlClient, app: AppId, account: AccountId) =>
  sql`select account from local_app_account_links
      where app = ${app} and requirement = 'executor'
        and subject = ${scopeSubject("user")} and account = ${account}`.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.catch(() => Effect.succeed(false)),
  );

export const installExecutorApp = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  config: ServerConfig,
) =>
  Effect.gen(function* () {
    const files = yield* executorAppSource(yield* appsPlatformOn);
    const existing = (yield* executor.apps.list({ owner, name: "Executor" }))[0];
    const current =
      existing === undefined ? undefined : yield* executor.apps.source({ owner, app: existing.id });
    const unchanged = current !== undefined && sourceFilesEqual(current.files, files);
    const app =
      existing === undefined
        ? (yield* executor.apps.deploy({ owner, name: "Executor", files })).app
        : unchanged
          ? existing
          : (yield* executor.apps.deploy({
              owner,
              app: existing.id,
              files,
            })).app;
    const requirement = app.requirements.accounts.executor;
    if (requirement === undefined) return yield* Effect.fail(new StorageError());
    const fields = {
      baseUrl: `http://127.0.0.1:${config.port}`,
      apiKey: Redacted.value(config.apiKey),
    };
    const [saved] = (yield* executor.accounts.list({ owner })).filter(
      (account) => account.provider === requirement.provider,
    );
    const added =
      saved === undefined
        ? yield* executor.managedAccounts.add({
            owner,
            provider: requirement.provider,
            method: "apiKey",
            label: "Local Executor",
            fields: Redacted.make(fields),
          })
        : undefined;
    const account = saved ?? added;
    if (account === undefined) return yield* Effect.fail(new StorageError());
    if (saved !== undefined && !(yield* credentialsMatch(sql, config, account.id, fields)))
      yield* executor.managedAccounts.replaceCredentials({
        owner,
        account: account.id,
        fields: Redacted.make(fields),
      });
    if (saved === undefined || !(yield* linked(sql, app.id, account.id)))
      yield* linkAccount(sql, executor, {
        app: app.id,
        scope: "user",
        requirement: "executor",
        account: account.id,
      }).pipe(Effect.catchTag("RequirementMismatch", () => new StorageError()));
    return { app: app.id, version: app.activeVersion, account: account.id };
  });
