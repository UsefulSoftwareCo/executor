import { latestStorageVersion, makeExecutorStorage } from "@executor-js/sdk/core";
import {
  createDataStepJournal,
  earlierRelease,
  earlierReleaseConverts,
} from "@executor-js/app-management/data-steps";
import { LocalConfigurationError } from "../contracts/auth.ts";
import { newerData, recordReleaseStorage } from "./data-versions.ts";
import { startupPhase } from "./startup-diagnostics.ts";
import { localDatabase } from "./local-database.ts";
import { migrateToolCallLog } from "./tool-call-log.ts";
import { Context, Deferred, Effect, FileSystem, Layer, Option, Path } from "effect";
import { SqlClient } from "effect/sql";
import * as Migrator from "effect/sql/Migrator";

const appAccountLinks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table local_app_account_links (
    app text not null references executor_apps(id) on delete cascade,
    requirement text not null,
    subject text,
    account text not null references executor_accounts(id) on delete cascade,
    created_at timestamp with time zone not null default now()
  )`;
  yield* sql`create unique index local_app_account_links_app
    on local_app_account_links (app, requirement, account) where subject is null`;
  yield* sql`create unique index local_app_account_links_user
    on local_app_account_links (app, subject, requirement, account) where subject is not null`;
  yield* sql`create index local_app_account_links_account on local_app_account_links (account)`;
  const [legacy] = yield* sql<{ readonly profiles: boolean }>`select
    to_regclass('executor_installations') is not null
      and to_regclass('executor_profile_app_copies') is not null as profiles`;
  if (legacy?.profiles !== true) return;
  yield* sql`insert into local_app_account_links (app, requirement, subject, account, created_at)
    select selected.app, selected.requirement, 'local', selected.account, min(selected.created_at)
      from (
        select i.app, i.created_at, b.key as requirement, a.id as account,
            row_number() over (partition by i.id, b.key order by e.ord) as position,
            case when d.requirements is null then jsonb_typeof(b.value) = 'string'
              else d.requirements::jsonb -> 'accounts' -> b.key ->> 'cardinality' = 'one' end
              as plain
          from executor_installations i
          join executor_apps app on app.id = i.app
          left join executor_deployments d on d.id = app.active_deployment
          cross join lateral jsonb_each(i.accounts::jsonb) b
          cross join lateral jsonb_array_elements_text(case jsonb_typeof(b.value)
              when 'array' then b.value
              when 'string' then jsonb_build_array(b.value)
              else '[]'::jsonb end) with ordinality e(account, ord)
          join executor_accounts a on a.id = e.account and a.owner = app.owner
          where i.enabled and i.status not in ('removing', 'removed')
            and not exists (select 1 from executor_profile_app_copies c,
              jsonb_array_elements_text(c.profiles::jsonb) listed(id) where listed.id = i.id)
      ) selected
      where selected.plain is not true or selected.position = 1
      group by selected.app, selected.requirement, selected.account
    on conflict do nothing`;
});

const migrateLocalProduct = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists private_local_migrations (
    migration_id integer primary key,
    created_at timestamp with time zone not null default now(),
    name text not null
  )`;
  yield* Migrator.make({})({
    table: "private_local_migrations",
    loader: Migrator.fromRecord({
      "1_data_steps": createDataStepJournal("private_local"),
      "2_app_account_links": appAccountLinks,
      "3_tool_calls": migrateToolCallLog,
    }),
  });
});

const guide = "https://executor.sh/docs/run/cli/upgrade#update-local-from-an-older-beta";

const olderData = (directory: string) =>
  new LocalConfigurationError({
    reason: "older-data",
    message: `Executor did not start, and it changed nothing in your data. An older version last used this data. Updating it straight to this version would lose linked accounts, profiles and saved sign-in clients. Back up ${directory}, start ${earlierRelease} on it once, stop it as soon as it prints its address, then start this version again:\n\n  npx executor@${earlierRelease} serve\n\nFor the desktop app and other installs: ${guide}`,
  });

const refuseNewerData = (directory: string, storage: string | undefined) =>
  Effect.gen(function* () {
    const opens = yield* newerData(
      directory,
      storage ?? latestStorageVersion,
      latestStorageVersion,
    );
    if (Option.isSome(opens))
      return yield* new LocalConfigurationError({
        reason: "newer-data",
        message: `Executor did not start, and it changed nothing in your data. A newer version has updated the data in ${directory}, and this version can't open it.${opens.value} Update Executor, then start it again. Don't reset the data: nothing is wrong with it.`,
      });
  });

export const openStorage = (directory: string, accepted?: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const location = path.join(directory, "executor.pglite");
    yield* fs.makeDirectory(location, { recursive: true, mode: 0o700 });
    yield* fs.chmod(location, 0o700);
    const context = yield* Layer.build(localDatabase(location));
    const sql = Context.get(context, SqlClient.SqlClient);
    const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    yield* refuseNewerData(directory, yield* storage.version);
    if (
      yield* earlierReleaseConverts("private_local").pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      )
    )
      return yield* olderData(directory);
    if (accepted !== undefined) yield* Deferred.succeed(accepted, undefined);
    yield* storage.migrate;
    yield* migrateLocalProduct.pipe(Effect.provideService(SqlClient.SqlClient, sql));
    yield* recordReleaseStorage(directory, latestStorageVersion);
    return { storage, sql };
  }).pipe(startupPhase("storage"));
