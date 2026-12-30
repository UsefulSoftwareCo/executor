import { createDataStepJournal } from "@executor-js/app-management/data-steps";
import { executorDatabase } from "@executor-js/sdk/core";
import { Deferred, Effect, FileSystem, Option, Path } from "effect";
import { SqlClient } from "effect/sql";
import { sqlAdapter } from "fumadb-effect/sql";
import { localDatabase } from "../src/implementation/local-database.ts";
import { openStorage } from "../src/implementation/storage.ts";

export const olderData = (version: string, statements: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const save = (name: string, contents: object) =>
      fs.writeFileString(path.join(directory, name), JSON.stringify(contents), { mode: 0o600 });
    yield* save("installation.json", {
      version: 1,
      id: "4125b304-e105-47e0-9583-81a32a514aa6",
      state: "file",
    });
    yield* save("keys.json", {
      apiKey: "a-key-only-this-test-uses-0123456789",
      encryptionKey: "ab".repeat(32),
    });
    const database = localDatabase(path.join(directory, "executor.pglite"));
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const migrator = yield* executorDatabase.client(sqlAdapter({ provider: "postgresql" }))
        .createMigrator;
      yield* (yield* migrator.migrateTo("4.0.0")).execute;
      while (Option.getOrUndefined(yield* migrator.version) !== version)
        yield* (yield* migrator.up()).execute;
      yield* createDataStepJournal("private_local");
      for (const statement of statements) yield* sql.unsafe(statement).unprepared;
    }).pipe(Effect.provide(database), Effect.scoped);
    const contents = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tables = yield* sql<{ readonly name: string }>`select tablename as name
        from pg_tables where schemaname = 'public' order by 1`;
      const columns = yield* sql`select table_name, column_name, data_type
        from information_schema.columns where table_schema = 'public' order by 1, 2`;
      const rows = yield* Effect.forEach(tables, ({ name }) =>
        sql`select t::text as row from ${sql(name)} t order by 1`.pipe(
          Effect.map((found) => [name, found] as const),
        ),
      );
      return { columns, rows };
    }).pipe(Effect.provide(database), Effect.scoped);
    const start = Effect.gen(function* () {
      const accepted = yield* Deferred.make<void>();
      const said = yield* openStorage(directory, accepted).pipe(
        Effect.scoped,
        Effect.as("started"),
        Effect.catchTag("LocalConfigurationError", ({ reason, message }) =>
          Effect.succeed(`${reason}: ${message}`),
        ),
      );
      return { said, accepted: yield* Deferred.isDone(accepted) };
    });
    return { directory, contents, start };
  });
