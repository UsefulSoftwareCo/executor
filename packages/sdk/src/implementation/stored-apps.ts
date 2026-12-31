import { Effect, Schema } from "effect";
import { SqlError } from "effect/sql";
import { AppNameTaken, AppNotFound, AppNotDeployed, AppSlugTaken } from "../contracts/apps.ts";
import type { Executor } from "../contracts/executor.ts";
import { type OwnerId, StorageError, type VersionId } from "../contracts/shared.ts";
import { StoredApp, StoredVersion } from "../contracts/storage.ts";
import { VersionNotFound } from "../contracts/version.ts";
import { query, type Query } from "./database.ts";

export const storedApp = (db: Query, input: Parameters<Executor["apps"]["get"]>[0]) =>
  Effect.gen(function* () {
    const row = yield* query(() =>
      db.findFirst("apps", {
        where: (b) =>
          b.and(
            b("id", "=", input.app),
            input.owner === undefined ? true : b("owner", "=", input.owner),
          ),
      }),
    );
    if (row === null) return yield* Effect.fail(new AppNotFound({ app: input.app }));
    return yield* Schema.decodeUnknownEffect(StoredApp)(row).pipe(
      Effect.mapError(() => new StorageError()),
    );
  });

export const lockApp = (db: Query, input: Parameters<Executor["apps"]["get"]>[0]) =>
  Effect.gen(function* () {
    const app = yield* storedApp(db, input);
    yield* query(() =>
      db.updateMany("apps", {
        where: (b) => b.and(b("id", "=", app.id), b("code", "=", app.code)),
        set: { code: app.code },
      }),
    );
    return yield* storedApp(db, input);
  });

export const storedVersion = (
  db: Query,
  app: Pick<StoredApp, "id" | "code" | "activeVersion">,
  version: VersionId | null = app.activeVersion,
  versionOwner?: OwnerId,
) =>
  Effect.gen(function* () {
    if (version === null) return yield* new AppNotDeployed({ app: app.id });
    const row = yield* query(() =>
      db.findFirst("deployments", {
        where: (b) =>
          b.and(
            b("id", "=", version),
            b("code", "=", app.code),
            versionOwner === undefined ? true : b("owner", "=", versionOwner),
          ),
      }),
    );
    if (row === null) return yield* Effect.fail(new VersionNotFound({ app: app.id, version }));
    return yield* Schema.decodeUnknownEffect(StoredVersion)(row).pipe(
      Effect.mapError(() => new StorageError()),
    );
  });

export const storedVersions = (
  db: Query,
  app: Pick<StoredApp, "code">,
  versions: ReadonlyArray<VersionId>,
) =>
  Effect.gen(function* () {
    const read = new Map<string, Effect.Effect<StoredVersion, StorageError>>();
    if (versions.length === 0) return read;
    const rows = yield* query(() =>
      db.findMany("deployments", {
        where: (b) => b.and(b("code", "=", app.code), b("id", "in", [...versions])),
      }),
    );
    for (const row of rows)
      read.set(
        row.id,
        yield* Effect.cached(
          Schema.decodeUnknownEffect(StoredVersion)(row).pipe(
            Effect.mapError(() => new StorageError()),
          ),
        ),
      );
    return read;
  });

export const appWriteFailure =
  (app: Pick<StoredApp, "owner" | "name" | "slug">) => (error: unknown) => {
    if (SqlError.isSqlError(error) && Schema.is(SqlError.UniqueViolation)(error.reason)) {
      if (error.reason.constraint === "executor_apps_owner_name")
        return new AppNameTaken({ owner: app.owner, name: app.name });
      if (error.reason.constraint === "executor_apps_owner_slug")
        return new AppSlugTaken({ owner: app.owner, slug: app.slug });
    }
    return new StorageError();
  };

export const createApp = (db: Query, app: StoredApp) => {
  const { activeVersion, ...row } = app;
  return db
    .create("apps", { ...row, activeDeployment: activeVersion })
    .pipe(Effect.mapError(appWriteFailure(app)));
};
