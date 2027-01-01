import { earlierRelease, earlierReleaseConverts } from "@executor-js/app-management/data-steps";
import { makeExecutorStorage } from "@executor-js/sdk/core";
import { compareReleaseVersions, ReleaseVersion } from "@executor-js/utils/release-version";
import { pgliteLayer } from "fumadb-effect/pglite";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { writeAtomically } from "./atomic-file.ts";
import { startParams } from "./local-database.ts";
import { registered } from "./service-client.ts";
import { lockDataDirectory, refuseEarlierServer, serviceVersion } from "./service-files.ts";

const ReleaseStorage = Schema.Record(Schema.String, Schema.String);
type ReleaseStorage = typeof ReleaseStorage.Type;

const ReleaseStorageJson = Schema.fromJsonString(ReleaseStorage);
const releaseStorageFile = "release-storage.json";

// external: releases up to lastListed are published and record no storage version of their own.
const listed = [
  ["2.0.0-beta.0", "4.0.0"],
  ["2.0.0-beta.5", "4.0.2"],
  ["2.0.0-beta.7", "4.0.3"],
  ["2.0.0-beta.8", "4.0.5"],
  ["2.0.0-beta.11", "4.0.7"],
  ["2.0.0-beta.15", "4.0.10"],
  ["2.0.0-beta.16", "4.0.12"],
  ["2.0.0-beta.18", "4.0.14"],
  ["2.0.0-beta.19", "4.0.15"],
  ["2.0.0-beta.32", "4.0.16"],
  ["2.0.0-beta.49", "4.0.17"],
  ["2.0.0-beta.86", "4.0.18"],
  ["2.0.0-beta.87", "4.0.20"],
  ["2.0.0-beta.100", "4.0.21"],
] as const;
const lastListed = "2.0.0-beta.122";

const isRelease = Schema.is(ReleaseVersion);
const parts = (storage: string) => storage.split(".").map(Number);
const atLeast = (storage: string, wanted: string) => {
  const [have, want] = [parts(storage), parts(wanted)];
  const index = want.findIndex((part, position) => part !== have[position]);
  return index === -1 || (have[index] ?? 0) > (want[index] ?? 0);
};

const readReleaseStorage = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs.readFileString(path.join(directory, releaseStorageFile)).pipe(
      Effect.flatMap(Schema.decodeEffect(ReleaseStorageJson)),
      Effect.orElseSucceed((): ReleaseStorage => ({})),
    );
  });

export const recordReleaseStorage = (directory: string, storage: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const release = yield* serviceVersion;
    const before = yield* readReleaseStorage(directory);
    if (!isRelease(release) || before[release] === storage) return;
    yield* writeAtomically(
      process.platform,
      directory,
      path.join(directory, releaseStorageFile),
      yield* Schema.encodeEffect(ReleaseStorageJson)({ ...before, [release]: storage }),
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Executor could not record the storage version it uses", error),
    ),
  );

const known = (recorded: ReleaseStorage) => [
  ...listed,
  ...Object.entries(recorded)
    .filter(([release]) => isRelease(release) && compareReleaseVersions(release, lastListed) > 0)
    .sort(([left], [right]) => compareReleaseVersions(left, right)),
];

const firstToOpen = (recorded: ReleaseStorage, storage: string) =>
  known(recorded).find(([, reads]) => atLeast(reads, storage))?.[0];

export interface LocalData {
  readonly storage: string;
  readonly needsEarlierRelease: boolean | undefined;
}

export type Opens =
  | { readonly answer: "yes" }
  | { readonly answer: "no" | "unknown"; readonly from: string | undefined }
  | { readonly answer: "earlier-first" };

export const releaseOpens = (
  target: string,
  data: LocalData | undefined,
  recorded: ReleaseStorage,
): Opens => {
  if (data === undefined || !isRelease(target)) return { answer: "unknown", from: undefined };
  if (compareReleaseVersions(target, earlierRelease) > 0) {
    if (data.needsEarlierRelease === undefined) return { answer: "unknown", from: undefined };
    if (data.needsEarlierRelease) return { answer: "earlier-first" };
  }
  const releases = known(recorded);
  const opens = releases.some(
    ([release, reads]) =>
      compareReleaseVersions(release, target) <= 0 && atLeast(reads, data.storage),
  );
  if (opens) return { answer: "yes" };
  const tooOld =
    compareReleaseVersions(target, lastListed) <= 0 ||
    releases.some(
      ([release, reads]) =>
        compareReleaseVersions(release, target) >= 0 && !atLeast(reads, data.storage),
    );
  return { answer: tooOld ? "no" : "unknown", from: firstToOpen(recorded, data.storage) };
};

const storageInDatabase = (directory: string, location: string) =>
  Effect.gen(function* () {
    yield* refuseEarlierServer(directory);
    yield* lockDataDirectory(directory);
    return yield* Effect.gen(function* () {
      const { version } = yield* makeExecutorStorage({ provider: "postgresql" });
      const storage = yield* version;
      const needsEarlierRelease = yield* earlierReleaseConverts("private_local");
      return storage === undefined ? undefined : { storage, needsEarlierRelease };
    }).pipe(Effect.provide(pgliteLayer({ dataDir: location, startParams })));
  }).pipe(Effect.scoped);

const unused = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(directory))) return true;
    yield* refuseEarlierServer(directory);
    yield* lockDataDirectory(directory);
    return true;
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );

const localData = (directory: string, location: string, recorded: ReleaseStorage) =>
  Effect.gen(function* () {
    const server = yield* registered(directory);
    if (Option.isNone(server)) return yield* storageInDatabase(directory, location);
    const { status, version } = server.value;
    if (status !== "ready" || !isRelease(version)) return undefined;
    const storage =
      compareReleaseVersions(version, lastListed) <= 0
        ? listed.findLast(([release]) => compareReleaseVersions(release, version) <= 0)?.[1]
        : recorded[version];
    // external: up to earlierRelease a server can run on data it has not converted.
    const needsEarlierRelease =
      compareReleaseVersions(version, earlierRelease) <= 0 ? undefined : false;
    return storage === undefined ? undefined : { storage, needsEarlierRelease };
  }).pipe(Effect.orElseSucceed(() => undefined));

export const opensData = (
  directory: string,
  target: string,
  running: { readonly release: string; readonly storage: string },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const location = path.join(directory, "executor.pglite");
    const saved = yield* fs
      .exists(path.join(location, "PG_VERSION"))
      .pipe(Effect.orElseSucceed(() => true));
    if (!saved)
      return (yield* unused(directory))
        ? ({ answer: "yes" } satisfies Opens)
        : ({ answer: "unknown", from: undefined } satisfies Opens);
    const recorded = {
      ...(yield* readReleaseStorage(directory)),
      [running.release]: running.storage,
    };
    return releaseOpens(target, yield* localData(directory, location, recorded), recorded);
  });

export const newerData = (directory: string, storage: string, latest: string) =>
  atLeast(latest, storage)
    ? Effect.succeed(Option.none<string>())
    : Effect.map(readReleaseStorage(directory), (recorded) => {
        const from = firstToOpen(recorded, storage);
        return Option.some(from === undefined ? "" : ` v${from} or later can.`);
      });
