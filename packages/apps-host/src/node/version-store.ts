import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { StoredSourceFiles } from "@executor-js/sdk/core";

export const KeptVersion = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  build: Schema.String,
  sourceCommit: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  files: StoredSourceFiles,
});
export type KeptVersion = typeof KeptVersion.Type;

export interface ListedVersion {
  readonly id: string;
  readonly owner: string;
  readonly createdAt: number;
  readonly fileCount: number;
}

export class VersionStoreError extends Schema.TaggedError<VersionStoreError>()(
  "VersionStoreError",
  { message: Schema.String },
) {}

export const KEPT_VERSIONS = 50;

export class VersionStore extends Context.Service<
  VersionStore,
  {
    readonly record: (app: string, version: KeptVersion) => Effect.Effect<void, VersionStoreError>;
    readonly list: (app: string) => Effect.Effect<ReadonlyArray<ListedVersion>, VersionStoreError>;
    readonly read: (
      app: string,
      version: string,
    ) => Effect.Effect<Option.Option<KeptVersion>, VersionStoreError>;
    readonly size: (
      app: string,
      version: string,
    ) => Effect.Effect<Option.Option<number>, VersionStoreError>;
    readonly forget: (app: string) => Effect.Effect<void, VersionStoreError>;
  }
>()("@executor-js/apps-host/VersionStore") {}

const safeId = /^[\w-]+$/u;

export const localVersionStore = (
  directory: string,
): Layer.Layer<VersionStore, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    VersionStore,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(KeptVersion));
      const failed = (error: { readonly message: string }) =>
        new VersionStoreError({ message: error.message });
      const checked = (id: string) =>
        safeId.test(id)
          ? Effect.succeed(id)
          : Effect.fail(new VersionStoreError({ message: `${id} is not an id.` }));
      const appDirectory = (app: string) =>
        Effect.map(checked(app), (id) => path.join(directory, id));
      const kept = (app: string) =>
        Effect.gen(function* () {
          const base = yield* appDirectory(app);
          if (!(yield* fs.exists(base))) return [];
          const kept: Array<KeptVersion> = [];
          for (const entry of yield* fs.readDirectory(base)) {
            if (!entry.endsWith(".json")) continue;
            kept.push(
              yield* fs
                .readFileString(path.join(base, entry))
                .pipe(Effect.flatMap(decode), Effect.mapError(failed)),
            );
          }
          return kept.sort((a, b) => b.createdAt - a.createdAt);
        }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error))));
      return VersionStore.of({
        record: (app, version) =>
          Effect.gen(function* () {
            const base = yield* appDirectory(app);
            const id = yield* checked(version.id);
            yield* fs.makeDirectory(base, { recursive: true });
            yield* fs.writeFileString(path.join(base, `${id}.json`), JSON.stringify(version));
            const older = (yield* kept(app)).slice(KEPT_VERSIONS);
            for (const old of older)
              yield* fs.remove(path.join(base, `${old.id}.json`), { force: true });
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
        list: (app) =>
          Effect.map(kept(app), (versions) =>
            versions.map((version) => ({
              id: version.id,
              owner: version.owner,
              createdAt: version.createdAt,
              fileCount: version.files.length,
            })),
          ),
        read: (app, version) =>
          Effect.gen(function* () {
            const target = path.join(yield* appDirectory(app), `${yield* checked(version)}.json`);
            if (!(yield* fs.exists(target))) return Option.none();
            return Option.some(
              yield* fs
                .readFileString(target)
                .pipe(Effect.flatMap(decode), Effect.mapError(failed)),
            );
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
        size: (app, version) =>
          Effect.gen(function* () {
            const target = path.join(yield* appDirectory(app), `${yield* checked(version)}.json`);
            if (!(yield* fs.exists(target))) return Option.none();
            return Option.some(Number((yield* fs.stat(target)).size));
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
        forget: (app) =>
          Effect.flatMap(appDirectory(app), (base) =>
            fs.remove(base, { recursive: true, force: true }),
          ).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
      });
    }),
  );
