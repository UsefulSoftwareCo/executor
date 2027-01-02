import { AppCodeId, AppId, BuildId, VersionId } from "@executor-js/sdk/core";
import { Context, type Effect, Schema } from "effect";

export const ErasureItem = Schema.Struct({
  app: AppId,
  code: AppCodeId,
  versions: Schema.NonEmptyArray(Schema.Struct({ id: VersionId, build: BuildId })),
  deletedAt: Schema.Int,
});
export type ErasureItem = typeof ErasureItem.Type;

export const FoundData = Schema.Struct({
  databaseBytes: Schema.Int,
  repository: Schema.Boolean,
  files: Schema.Struct({ count: Schema.Int, bytes: Schema.Int, digest: Schema.String }),
});
export type FoundData = typeof FoundData.Type;

export const InspectedApp = Schema.Struct({ item: ErasureItem, found: FoundData });
export type InspectedApp = typeof InspectedApp.Type;

export const ErasureListId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)).pipe(
  Schema.brand("ErasureListId"),
);
export type ErasureListId = typeof ErasureListId.Type;

export const ErasureInput = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("inspect"),
    items: Schema.NonEmptyArray(ErasureItem).check(Schema.isMaxLength(20)),
  }),
  Schema.Struct({ mode: Schema.Literals(["hold", "restore", "erase"]), list: ErasureListId }),
]);
export type ErasureInput = typeof ErasureInput.Type;
export type ErasureMode = ErasureInput["mode"];

export type ErasureRefusal =
  | "app-exists"
  | "app-in-use"
  | "copied-by-another-app"
  | "published"
  | "build-shared"
  | "organization-removal-unfinished"
  | "versions-changed"
  | "deleted-too-recently"
  | "database-running"
  | "data-changed"
  | "not-held"
  | "no-restore-point";

export interface ErasureResult {
  readonly app: AppId;
  readonly done: ErasureMode | null;
  readonly kept: ErasureRefusal | null;
  readonly found: FoundData | null;
}

export interface ErasureReport {
  readonly list: ErasureListId | null;
  readonly results: ReadonlyArray<ErasureResult>;
}

export interface RunningMark {
  readonly run: string;
  readonly at: number;
  readonly tag: string;
}

export interface StoredFile {
  readonly key: string;
  readonly bytes: number;
  readonly checksum: string;
}

export class ErasureStoreFailed extends Schema.TaggedError<ErasureStoreFailed>()(
  "ErasureStoreFailed",
  { store: Schema.Literals(["records", "database", "repository", "files"]) },
) {}

export class ErasureListUnknown extends Schema.TaggedError<ErasureListUnknown>()(
  "ErasureListUnknown",
  { list: Schema.String },
) {}

export class ErasureAlreadyRunning extends Schema.TaggedError<ErasureAlreadyRunning>()(
  "ErasureAlreadyRunning",
  {},
) {}

type Stored<A> = Effect.Effect<A, ErasureStoreFailed>;

interface FileStore {
  readonly list: (folder: string) => Stored<ReadonlyArray<StoredFile>>;
}

export class ErasureStores extends Context.Service<
  ErasureStores,
  {
    readonly database: (app: AppId) => {
      readonly stored: Stored<{
        readonly bytes: number | null;
        readonly restorePoint: string | null;
      }>;
      readonly erase: Stored<boolean>;
      readonly restore: (restorePoint: string) => Stored<boolean>;
    };
    readonly repository: (code: AppCodeId) => {
      readonly stored: Stored<boolean>;
      readonly erase: Stored<void>;
    };
    readonly files: FileStore;
    readonly held: FileStore & {
      readonly remove: (keys: ReadonlyArray<string>) => Stored<void>;
      readonly copy: (key: string, to: string) => Stored<void>;
      readonly take: (key: string, to: string) => Stored<void>;
      readonly copyBack: (key: string, to: string) => Stored<void>;
      readonly giveBack: (key: string, to: string) => Stored<void>;
      readonly read: (key: string) => Stored<string | null>;
      readonly write: (key: string, text: string) => Stored<void>;
      readonly running: Stored<RunningMark | null>;
      readonly markRunning: (run: string, replacing: RunningMark | null) => Stored<boolean>;
    };
  }
>()("executor/cloud/ErasureStores") {}
