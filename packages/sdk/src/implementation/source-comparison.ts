import { failureAttributes } from "@executor-js/telemetry/failed-span";
import { Effect, Predicate, Schema } from "effect";
import type { BlobKey, BlobStorage } from "../contracts/blobs.ts";
import type { ListingRoom, ListingRoomPolicy } from "../contracts/declarations.ts";
import type {
  RunningSource,
  SourceComparisonInput,
  ComparedSources,
  NotCompared,
} from "../contracts/executor.ts";
import { StorageError } from "../contracts/shared.ts";
import {
  SourceError,
  StoredSourceFiles,
  isServedAsIsPath,
  isTextFile,
  type AppSourceStorage,
  type SourceFile,
} from "../contracts/source.ts";
import type { Query } from "./database.ts";
import { initialSourceKey } from "./initial-source.ts";
import { makeRoomHold } from "./listing-room.ts";
import { storedApp, storedVersion } from "./stored-apps.ts";
import { versionSourceKey } from "./version-source.ts";

export const comparisonBytesPerCharacter = 12;
export const largestStored = 4 * 1024 * 1024;
export const readBytesPerStored = 5;

const comparedTexts = (files: ReadonlyArray<SourceFile>) =>
  files.filter(isTextFile).filter(({ path }) => !isServedAsIsPath(true, path));

const textLength = (files: ReadonlyArray<SourceFile>) =>
  comparedTexts(files).reduce((sum, { content }) => sum + content.length, 0);

const decodeFiles = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredSourceFiles));

type Stored = Pick<RunningSource, "size" | "files">;

class TooLarge extends Schema.TaggedError<TooLarge>()("TooLarge", {}) {}
class NoRoom extends Schema.TaggedError<NoRoom>()("NoRoom", {}) {}

const reasonOf = (error: unknown): NotCompared => {
  if (Schema.is(TooLarge)(error)) return "too-large";
  if (Schema.is(NoRoom)(error)) return "no-room";
  return Schema.is(SourceError)(error) && error.reason === "limit" ? "too-large" : "unreadable";
};

const failureFacts = (error: unknown) => ({
  "executor.source_comparison.not_compared": reasonOf(error),
  "error.type": Schema.is(SourceError)(error)
    ? `SourceError:${error.reason}`
    : Predicate.hasProperty(error, "_tag")
      ? String(error._tag)
      : "unknown",
  ...failureAttributes(error),
});

export const makeSourceComparison = (options: {
  readonly db: Query;
  readonly blobs: BlobStorage;
  readonly sources: AppSourceStorage;
  readonly room: ListingRoom;
  readonly policy: ListingRoomPolicy | undefined;
}) => {
  const { db, blobs, sources } = options;
  const stored = (key: BlobKey): Stored => ({
    size: blobs.stream(key, { offset: 0, length: 0 }).pipe(
      Effect.flatMap(Effect.fromOption),
      Effect.map(({ size }) => size),
    ),
    files: blobs.get(key).pipe(
      Effect.flatMap(Effect.fromOption),
      Effect.flatMap((bytes) => decodeFiles(new TextDecoder().decode(bytes))),
    ),
  });
  const roomFor = (bytes: number) => {
    const { policy } = options;
    if (policy === undefined) return Effect.succeed(Effect.void);
    const hold = makeRoomHold();
    return Effect.flatMap(
      options.room.take({ policy, bytes, waitMillis: 0, yields: () => false, hold }),
      (came) => (came ? Effect.succeed(hold.release) : Effect.fail(new NoRoom())),
    );
  };
  const textsWithin = ({ size, files }: Stored, characters: number) =>
    Effect.gen(function* () {
      const bytes = yield* size;
      if (bytes > largestStored) return yield* new TooLarge();
      const texts = yield* Effect.acquireUseRelease(
        roomFor(bytes * readBytesPerStored),
        () => Effect.map(files, comparedTexts),
        (release) => release,
      );
      return textLength(texts) > characters ? yield* new TooLarge() : texts;
    });
  const replacedBy = (
    input: SourceComparisonInput,
    runningElsewhere: Effect.Effect<RunningSource | undefined, StorageError>,
  ) =>
    Effect.gen(function* () {
      const app = yield* storedApp(db, input);
      const today =
        app.activeVersion === null
          ? undefined
          : yield* Effect.map(storedVersion(db, app), ({ id, sourceCommit }): RunningSource => ({
              id,
              saved: sourceCommit !== null,
              ...stored(versionSourceKey(id)),
            }));
      return { app, running: today ?? (yield* runningElsewhere) };
    }).pipe(Effect.withSpan("sdk.apps.replaced_version"), Effect.result);
  const compared = <A>(
    replaced: Effect.Success<ReturnType<typeof replacedBy>>,
    input: SourceComparisonInput,
    use: (sources: ComparedSources) => A,
  ) =>
    Effect.gen(function* () {
      const { app, running } = yield* Effect.fromResult(replaced);
      const facts = running === undefined ? undefined : { id: running.id, saved: running.saved };
      const unsaved = running?.saved === false ? running : undefined;
      if (unsaved === undefined && input.files === undefined)
        return use({ running: facts, sources: undefined });
      let left = input.characters - (input.files === undefined ? 0 : textLength(input.files));
      if (left < 0) return yield* new TooLarge();
      return yield* Effect.acquireUseRelease(
        roomFor(input.characters * comparisonBytesPerCharacter),
        () =>
          Effect.gen(function* () {
            const runningFiles =
              unsaved === undefined ? undefined : yield* textsWithin(unsaved, left);
            left -= textLength(runningFiles ?? []);
            const saved =
              app.repository === null
                ? {
                    commit: undefined,
                    files: yield* textsWithin(stored(initialSourceKey(app.code)), left),
                  }
                : yield* Effect.map(
                    sources.within(app.code, "main", left),
                    ({ revision, files }) => ({ commit: revision.commit, files }),
                  );
            left -= textLength(saved.files);
            const next =
              input.files ??
              (input.commit === saved.commit
                ? saved.files
                : (yield* sources.within(app.code, input.commit, left)).files);
            return use({ running: facts, sources: { running: runningFiles, saved, next } });
          }),
        (release) => release,
      );
    }).pipe(
      Effect.tapError((error) => Effect.annotateCurrentSpan(failureFacts(error))),
      Effect.mapError(reasonOf),
      Effect.result,
      Effect.withSpan("sdk.apps.compare_sources"),
    );
  return <A>(
    input: SourceComparisonInput,
    use: (sources: ComparedSources) => A,
    runningElsewhere: Effect.Effect<RunningSource | undefined, StorageError> = Effect.succeed(
      undefined,
    ),
  ) =>
    Effect.map(replacedBy(input, runningElsewhere), (replaced) => compared(replaced, input, use));
};
