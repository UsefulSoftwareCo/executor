import { Cause, Context, Effect, ErrorReporter, Option, Schema } from "effect";
import { BlobKey, type BlobStorage } from "../contracts/blobs.ts";
import { type AppCodeId, StorageError } from "../contracts/shared.ts";
import {
  SourceError,
  StoredSourceFiles,
  type AppSourceStorage,
  type SourceFiles,
} from "../contracts/source.ts";
import { admitSource, admitStoredSource } from "./source-room.ts";
import { AppFields } from "../contracts/apps.ts";
import type { StoredApp } from "../contracts/storage.ts";
import { database, query, type Query } from "./database.ts";
import type { ExecutorDatabase } from "./storage.ts";
import { storeBytes, uploadsFrom } from "./public-files.ts";

export const initialSourceKey = (code: AppCodeId) =>
  BlobKey.make(`app-source/${code}/initial.json`);

export const writeInitialSource = (blobs: BlobStorage, code: AppCodeId, files: SourceFiles) =>
  blobs
    .put(initialSourceKey(code), new TextEncoder().encode(JSON.stringify(files)))
    .pipe(Effect.mapError(() => new SourceError({ reason: "storage" })));

export const readInitialSource = (blobs: BlobStorage, code: AppCodeId) =>
  Effect.gen(function* () {
    yield* admitStoredSource(blobs, initialSourceKey(code)).pipe(
      Effect.mapError(
        (error) => new SourceError({ reason: error.sourceBusy ? "busy" : "storage" }),
      ),
    );
    const value = yield* blobs
      .get(initialSourceKey(code))
      .pipe(Effect.mapError(() => new SourceError({ reason: "storage" })));
    if (Option.isNone(value)) return yield* new SourceError({ reason: "not-found" });
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(StoredSourceFiles))(
      new TextDecoder().decode(value.value),
    ).pipe(Effect.mapError(() => new SourceError({ reason: "invalid-source" })));
  }).pipe(Effect.withSpan("source.initial.read"));

export const initializeAppRepository = (
  db: Query,
  sources: AppSourceStorage,
  blobs: BlobStorage,
  app: Pick<StoredApp, "id" | "code" | "repository">,
) =>
  Effect.gen(function* () {
    if (app.repository !== null) return Option.none();
    const initial = yield* readInitialSource(blobs, app.code);
    const storedBytes = initial.reduce(
      (bytes, file) => bytes + ("object" in file ? file.size : 0),
      0,
    );
    yield* admitSource(storedBytes);
    const files = uploadsFrom(initial, storeBytes(blobs, app.code));
    yield* sources
      .commit({ code: app.code, expected: null, files, message: "Create app" })
      .pipe(
        Effect.catchTag("SourceError", (error) =>
          error.reason === "conflict" ? Effect.void : Effect.fail(error),
        ),
      );
    const source = yield* sources.workspace(app.code);
    if (source === null) return yield* new SourceError({ reason: "not-found" });
    yield* query(() =>
      db.updateMany("apps", {
        where: (b) =>
          b.and(b("id", "=", app.id), b("code", "=", app.code), b("repository", "is", null)),
        set: { repository: app.code },
      }),
    );
    return Option.some(source);
  }).pipe(Effect.withSpan("apps.repository.initialize"));

export const recoverAppRepositories = (options: {
  readonly database: ExecutorDatabase;
  readonly sources: AppSourceStorage;
  readonly blobs: BlobStorage;
}) =>
  Effect.gen(function* () {
    const db = database(options.database);
    const rows = yield* query(() =>
      db.findMany("apps", {
        select: ["id", "code", "repository"],
        where: (b) => b("repository", "is", null),
      }),
    );
    const pending = yield* Schema.decodeUnknownEffect(
      Schema.Array(
        Schema.Struct({
          id: AppFields.fields.id,
          code: AppFields.fields.code,
          repository: AppFields.fields.repository,
        }),
      ),
    )(rows).pipe(Effect.mapError(() => new StorageError()));
    yield* Effect.forEach(
      pending,
      (app) =>
        initializeAppRepository(db, options.sources, options.blobs, app).pipe(
          Effect.catchCause((cause) =>
            Effect.andThen(
              Cause.hasDies(cause)
                ? ErrorReporter.report(Cause.fromReasons(cause.reasons.filter(Cause.isDieReason)))
                : Effect.void,
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("App repository initialization failed", { app: app.id }),
            ),
          ),
        ),
      { concurrency: 1, discard: true },
    );
  }).pipe(Effect.withSpan("apps.repository.recover"));

export class AppRepositoryRecovery extends Context.Service<
  AppRepositoryRecovery,
  Effect.Effect<void, StorageError>
>()("executor/AppRepositoryRecovery") {}
