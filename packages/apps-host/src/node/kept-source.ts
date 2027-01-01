import {
  VersionId,
  VersionNotFound,
  type AppCodeId,
  type AppId,
  type Executor,
  type OwnerId,
  type RunningSource,
  StorageError,
  SourceAdmission,
} from "@executor-js/sdk/core";
import { Effect, Option } from "effect";
import type { KeptVersion, VersionStore } from "./version-store.ts";

type Apps = Pick<Executor["apps"], "get" | "source" | "versions">;

interface Kept {
  readonly apps: Apps;
  readonly running: (
    app: AppId,
  ) => Effect.Effect<{ readonly id: string } | undefined, StorageError>;
  readonly versions: VersionStore["Service"] | undefined;
}

const notToday = (error: { readonly _tag: string }) =>
  error._tag === "AppNotDeployed" || error._tag === "VersionNotFound";

const ownedBy = (owner: OwnerId | undefined) => (version: { readonly owner: string }) =>
  owner === undefined || version.owner === owner;

export const keptMetadata = (code: AppCodeId, version: KeptVersion) => ({
  id: VersionId.make(version.id),
  code,
  owner: version.owner as OwnerId,
  sourceCommit: version.sourceCommit,
  build: version.build,
  createdAt: new Date(version.createdAt),
});

export const admitKeptVersion = (versions: VersionStore["Service"], app: AppId, wanted: string) =>
  Effect.gen(function* () {
    const admit = yield* SourceAdmission;
    if (admit !== undefined) {
      const size = yield* versions
        .size(app, wanted)
        .pipe(Effect.mapError(() => new StorageError()));
      if (Option.isSome(size))
        yield* admit(size.value).pipe(
          Effect.mapError(() => new StorageError({ sourceBusy: true })),
        );
    }
  });

export const keptVersion = (
  { apps, running, versions }: Kept,
  input: {
    readonly app: AppId;
    readonly owner?: OwnerId | undefined;
    readonly version?: VersionId | undefined;
    readonly versionOwner?: OwnerId | undefined;
  },
) =>
  Effect.gen(function* () {
    const app = yield* apps.get({ app: input.app, owner: input.owner });
    const wanted = input.version ?? (yield* running(input.app))?.id;
    if (versions !== undefined && wanted !== undefined)
      yield* admitKeptVersion(versions, input.app, wanted);
    const version =
      wanted === undefined || versions === undefined
        ? Option.none<KeptVersion>()
        : yield* versions.read(input.app, wanted).pipe(
            Effect.orElseSucceed(() => Option.none<KeptVersion>()),
            Effect.map(Option.filter(ownedBy(input.versionOwner))),
          );
    return Option.isNone(version)
      ? yield* new VersionNotFound({ app: input.app, version: VersionId.make(wanted ?? "none") })
      : { app, version: version.value };
  });

export const runningKept = (
  {
    running,
    versions,
  }: Pick<Kept, "versions"> & {
    readonly running: (
      app: AppId,
    ) => Effect.Effect<
      { readonly id: string; readonly source_commit: string | null } | undefined,
      StorageError
    >;
  },
  app: AppId,
): Effect.Effect<RunningSource | undefined, StorageError> =>
  Effect.map(running(app), (found) => {
    if (found === undefined) return undefined;
    const id = VersionId.make(found.id);
    const missing = Effect.fail(new VersionNotFound({ app, version: id }));
    return {
      id,
      saved: found.source_commit !== null,
      size:
        versions === undefined
          ? missing
          : Effect.flatMap(versions.size(app, id), Effect.fromOption),
      files:
        versions === undefined
          ? missing
          : versions.read(app, id).pipe(
              Effect.flatMap(Effect.fromOption),
              Effect.map(({ files }) => files),
            ),
    };
  });

export const withKeptSource = (kept: Kept): Pick<Apps, "source" | "versions"> => ({
  source: (input) =>
    kept.apps.source(input).pipe(
      Effect.catchIf(notToday, (error) =>
        Effect.flatMap(kept.running(input.app), (running) =>
          running === undefined
            ? Effect.fail(error)
            : Effect.map(keptVersion(kept, input), ({ app, version }) => ({
                ...keptMetadata(app.code, version),
                files: version.files,
              })),
        ),
      ),
    ) as ReturnType<Apps["source"]>,
  versions: (input) =>
    Effect.gen(function* () {
      const today = yield* kept.apps.versions(input);
      if (today.length > 0 || kept.versions === undefined) return today;
      if ((yield* kept.running(input.app)) === undefined) return today;
      const app = yield* kept.apps.get({ app: input.app, owner: input.owner });
      const listed = yield* kept.versions.list(app.id).pipe(Effect.orElseSucceed(() => []));
      return listed.filter(ownedBy(input.versionOwner)).map((version) => ({
        id: VersionId.make(version.id),
        code: app.code,
        owner: version.owner as OwnerId,
        createdAt: new Date(version.createdAt),
        fileCount: Math.max(1, version.fileCount),
      }));
    }) as ReturnType<Apps["versions"]>,
});
