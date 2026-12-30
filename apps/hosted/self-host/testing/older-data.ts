import { PGlite } from "@electric-sql/pglite";
import { PgliteClient } from "@effect/sql-pglite";
import { createDataStepJournal } from "@executor-js/app-management/data-steps";
import { executorDatabase } from "@executor-js/sdk/core";
import { ConfigProvider, Effect, Layer, Option } from "effect";
import { sqlAdapter } from "fumadb-effect/sql";
import { selfHostDatabaseSchema } from "../src/implementation/database-schema.ts";

const settings = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: {
      BETTER_AUTH_URL: "http://localhost:4400",
      BETTER_AUTH_SECRET: "a-secret-only-this-test-uses-0123456789",
    },
  }),
);

export const olderData = (version: string) =>
  Effect.gen(function* () {
    const pg = yield* Effect.acquireRelease(
      Effect.promise(() => PGlite.create()),
      (live) => Effect.promise(() => live.close()),
    );
    const client = PgliteClient.layer({ liveClient: pg });
    const run = (statement: string) => Effect.promise(() => pg.exec(statement));
    yield* Effect.gen(function* () {
      const migrator = yield* executorDatabase.client(sqlAdapter({ provider: "postgresql" }))
        .createMigrator;
      yield* (yield* migrator.migrateTo("4.0.0")).execute;
      while (Option.getOrUndefined(yield* migrator.version) !== version)
        yield* (yield* migrator.up()).execute;
      yield* createDataStepJournal("private_hosted");
    }).pipe(Effect.provide(client));
    yield* run(`insert into executor_apps (id, code, owner, name, slug, created_at)
      values ('app_notes', 'code', 'organization:team', 'Notes', 'notes', now())`);
    yield* run(`insert into executor_providers (id, definition) values ('provider', '{}')`);
    yield* run(`insert into executor_accounts
        (id, owner, provider, method, label, encrypted_credentials, created_at)
      values ('acc_home', 'organization:team', 'provider', 'key', 'Home', '\\x01', now())`);
    const contents = Effect.promise(async () => {
      const { rows: tables } = await pg.query<{ readonly name: string }>(
        `select format('%I.%I', schemaname, tablename) as name from pg_tables
          where schemaname not in ('pg_catalog', 'information_schema') order by 1`,
      );
      const { rows: columns } = await pg.query(
        `select table_name, column_name, data_type, is_nullable from information_schema.columns
          where table_schema = 'public' order by 1, 2`,
      );
      const kept: Record<string, ReadonlyArray<unknown>> = {};
      for (const { name } of tables)
        kept[name] = (await pg.query(`select t::text as row from ${name} t order by 1`)).rows;
      return { columns, kept };
    });
    const start = Layer.build(
      selfHostDatabaseSchema.pipe(Layer.provideMerge(client), Layer.provide(settings)),
    ).pipe(
      Effect.scoped,
      Effect.as("started"),
      Effect.catchTag("EarlierReleaseNeeded", ({ message }) => Effect.succeed(message)),
    );
    return { run, contents, start };
  });
