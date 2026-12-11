import { Effect, Option } from "effect";
import { SqlClient } from "effect/sql";
import { sqlAdapter } from "fumadb-effect/sql";
import type { Provider as SqlProvider } from "fumadb-effect";
import { makeReactiveStore } from "@executor-js/reactivity";
import { StorageError, type OwnerId } from "../contracts/shared.ts";
import { bindOrm } from "./reactive-orm.ts";
import {
  currentIndexes,
  executorDatabase,
  storageSchemas,
  trailingStorageIndexVersions,
} from "./storage-migrations.ts";
import { storageMigrationFailed } from "./storage-migration-error.ts";
import { makeToolSearchStore } from "./tool-search-store.ts";

const latestVersion = storageSchemas.at(-1)?.version;

/**
 * external: Postgres holds `pg_advisory_xact_lock` until the transaction that took it ends, so
 * the database's `exclusive` works only on Postgres, and calling it outside a transaction is a
 * defect it dies on. A key names what it serializes, so two callers cannot pick the same lock by
 * accident. Only the SDK's own storage and service implementations may add a `kind`, never a
 * product or an app, and only with review: each one is a raw-SQL lock every product's database
 * takes.
 */
export interface ExclusiveKey {
  readonly kind: "oauth-subject-accounts";
  readonly owner: OwnerId;
}

export const makeExecutorStorage = (options: { readonly provider: SqlProvider }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const reactivity = yield* makeReactiveStore({ namespace: "executor" });
    const client = executorDatabase.client(sqlAdapter({ provider: options.provider }));
    const db = {
      ...bindOrm(client.orm("4.0.21"), sql, reactivity),
      exclusive: (key: ExclusiveKey) =>
        Effect.gen(function* () {
          if (!(yield* reactivity.inTransaction))
            return yield* Effect.die(
              new Error(`exclusive(${key.kind}) was called outside a transaction`),
            );
          yield* sql`select pg_advisory_xact_lock(
            hashtextextended(${`${key.kind}:${key.owner}`}, 0))`.pipe(
            Effect.mapError(() => new StorageError()),
          );
        }),
    };
    const checkMigration = Effect.gen(function* () {
      const migrator = yield* client.createMigrator;
      const version = yield* migrator.version;
      if (Option.isNone(version)) return;
      if (!storageSchemas.some((entry) => entry.version === version.value))
        return yield* new StorageError();
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError((cause) => storageMigrationFailed(cause)),
    );
    const upgrade = (stopAt: ReadonlySet<string>) =>
      Effect.gen(function* () {
        yield* checkMigration;
        const migrator = yield* client.createMigrator;
        const version = yield* migrator.version;
        if (Option.isNone(version)) {
          yield* Effect.gen(function* () {
            yield* (yield* migrator.migrateToLatest()).execute;
            yield* Effect.forEach(currentIndexes, (statement) => sql.unsafe(statement).unprepared, {
              discard: true,
            });
          }).pipe(Effect.mapError((cause) => storageMigrationFailed(cause, latestVersion)));
          return;
        }
        const current = storageSchemas.findIndex((entry) => entry.version === version.value);
        for (const entry of storageSchemas.slice(current + 1)) {
          if (stopAt.has(entry.version)) return;
          yield* Effect.gen(function* () {
            yield* (yield* migrator.up()).execute;
          }).pipe(Effect.mapError((cause) => storageMigrationFailed(cause, entry.version)));
        }
      }).pipe(
        sql.withTransaction,
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((cause) => storageMigrationFailed(cause)),
      );
    const migrateTables = upgrade(trailingStorageIndexVersions);
    const migrate = upgrade(new Set());
    const version = Effect.gen(function* () {
      const migrator = yield* client.createMigrator;
      return Option.getOrUndefined(yield* migrator.version);
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(() => new StorageError()),
    );
    return {
      orm: (_version: "4.0.21") => db,
      reactivity,
      toolSearch: makeToolSearchStore(sql),
      checkMigration,
      migrateTables,
      migrate,
      version,
    };
  });
export type ExecutorDatabase = Effect.Success<ReturnType<typeof makeExecutorStorage>>;
