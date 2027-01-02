import { Effect, Option, Schema } from "effect";
import { BlobKey, type BlobStorage } from "../contracts/blobs.ts";
import { VersionId, StorageError } from "../contracts/shared.ts";
import { admitStoredSource } from "./source-room.ts";
import { StoredSourceFiles, type SourceFiles } from "../contracts/source.ts";

export const versionSourceKey = (version: VersionId) =>
  BlobKey.make(`deployments/${version}/source.json`);

export const writeVersionSource = (blobs: BlobStorage, version: VersionId, files: SourceFiles) =>
  blobs
    .put(versionSourceKey(version), new TextEncoder().encode(JSON.stringify(files)))
    .pipe(Effect.mapError(() => new StorageError()));

export const findVersionSource = (blobs: BlobStorage, version: VersionId) =>
  Effect.gen(function* () {
    yield* admitStoredSource(blobs, versionSourceKey(version));
    const bytes = yield* blobs
      .get(versionSourceKey(version))
      .pipe(Effect.mapError(() => new StorageError()));
    if (Option.isNone(bytes)) return Option.none<SourceFiles>();
    return Option.some(
      yield* Schema.decodeUnknownEffect(Schema.fromJsonString(StoredSourceFiles))(
        new TextDecoder().decode(bytes.value),
      ).pipe(Effect.mapError(() => new StorageError())),
    );
  });

export const readVersionSource = (blobs: BlobStorage, version: VersionId) =>
  findVersionSource(blobs, version).pipe(
    Effect.flatMap((found) =>
      Option.isSome(found) ? Effect.succeed(found.value) : Effect.fail(new StorageError()),
    ),
  );
