import { Schema } from "effect";
import { ReleaseVersion } from "@executor-js/utils/release-version";

export const platformTargets = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
] as const;

export const PlatformTarget = Schema.Literals(platformTargets);
export type PlatformTarget = typeof PlatformTarget.Type;

export const ProductTarget = Schema.Literals([...platformTargets, "neutral", "darwin-universal"]);
export type ProductTarget = typeof ProductTarget.Type;

export const Sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
export const Sha512 = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]{86}==$/u));

export const ProductKey = Sha256.pipe(Schema.brand("ProductKey"));
export type ProductKey = typeof ProductKey.Type;

export const ProductId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]*(?:@[a-z0-9-]+)?$/u),
).pipe(Schema.brand("ProductId"));
export type ProductId = typeof ProductId.Type;

export const CommitSha = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u));

export const FilesInput = Schema.Struct({
  kind: Schema.Literal("files"),
  patterns: Schema.Array(Schema.String),
  files: Schema.Int.check(Schema.isGreaterThan(0)),
  digest: Sha256,
});

export const ProductInput = Schema.Union([
  FilesInput,
  Schema.Struct({ kind: Schema.Literal("product"), product: ProductId, key: ProductKey }),
  Schema.Struct({ kind: Schema.Literal("value"), name: Schema.String, value: Schema.String }),
]);
export type ProductInput = typeof ProductInput.Type;

export const FileRole = Schema.Literals([
  "release-asset",
  "npm-package",
  "image-archive",
  "update-feed",
  "homebrew-formula",
  "intermediate",
]);
export type FileRole = typeof FileRole.Type;

export const ProductFile = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("file"),
    path: Schema.String,
    role: FileRole,
    bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    sha256: Sha256,
    sha512: Sha512,
  }),
  Schema.Struct({
    kind: Schema.Literal("tree"),
    path: Schema.String,
    role: Schema.Literal("intermediate"),
    files: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    sha256: Sha256,
  }),
]);
export type ProductFile = typeof ProductFile.Type;

export const UpdateFiles = Schema.Array(
  Schema.Struct({
    url: Schema.String,
    sha512: Schema.String,
    size: Schema.Number,
    blockMapSize: Schema.optional(Schema.Number),
    isAdminRightsRequired: Schema.optional(Schema.Boolean),
  }),
);
export type UpdateFiles = typeof UpdateFiles.Type;

export const updateDetail = "update files";

export const Finish = Schema.Literals(["final", "needs-signing", "depends-on-signing"]);
export type Finish = typeof Finish.Type;

export const ProductRecord = Schema.Struct({
  id: ProductId,
  target: ProductTarget,
  key: ProductKey,
  versioned: Schema.Boolean,
  finish: Finish,
  inputs: Schema.Array(ProductInput),
  files: Schema.Array(ProductFile),
  outcome: Schema.Literals(["built", "reused"]),
  seconds: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  startedAt: Schema.optional(Schema.String),
  builtOn: Schema.String,
  details: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type ProductRecord = typeof ProductRecord.Type;

export const ProductManifest = Schema.Struct({
  format: Schema.Literal(1),
  commit: CommitSha,
  tree: Schema.Literals(["clean", "modified"]),
  version: ReleaseVersion,
  products: Schema.Array(ProductRecord),
  missing: Schema.Array(Schema.Struct({ id: ProductId, reason: Schema.String })),
  seconds: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type ProductManifest = typeof ProductManifest.Type;

export const ProductManifestJson = Schema.fromJsonString(ProductManifest);
