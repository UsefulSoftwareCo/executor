import { Schema } from "effect";
import { proofStoreZone } from "./proof-store.ts";

export const productStoreStack = "executor-product-store";
export const productStoreStage = "shared";
export const productBucketName = "executor-release-products";
export const productWorkerName = "executor-product-store";
export const productStoreHost = `products.${proofStoreZone}`;
export const productStoreOrigin = `https://${productStoreHost}`;
export const sharedProductStore = "shared";
export const productOidcAudience = productStoreOrigin;

export const productStoreAccount = "6691acaf4b3f35d16446cce82110a6c5";

export const productRetentionDays = 14;
export const productRefreshDays = 11;
export const recordRetentionDays = 400;
export const incompleteUploadRetentionDays = 1;

export const storePrefixes = {
  products: "products/",
  latest: "latest/",
  notary: "notary/",
  candidates: "candidates/",
  releases: "releases/",
  rehearsals: "rehearsals/",
  proofs: "proofs/",
} as const;

export const expiringPrefixes = [
  storePrefixes.products,
  storePrefixes.latest,
  storePrefixes.notary,
  storePrefixes.candidates,
  storePrefixes.rehearsals,
  storePrefixes.proofs,
] as const;

export const productStoreLimits = {
  partBytes: 64 * 1024 * 1024,
  maxSmallObjectBytes: 32 * 1024 * 1024,
  maxListKeys: 1000,
  requestSeconds: 300,
  smallRequestSeconds: 30,
  attempts: 4,
} as const;

export const productStorePolicy = {
  repository: "UsefulSoftwareCo/executor-next",
  repositoryId: "1375566752",
  repositoryOwnerId: "283281052",
  workflowPrefix: "UsefulSoftwareCo/executor-next/.github/workflows/",
  writeWorkflows: [
    ".github/workflows/release-pipeline.yml",
    ".github/workflows/release-verify.yml",
    ".github/workflows/release.yml",
    ".github/workflows/apps-publish.yml",
    ".github/workflows/apps-watch.yml",
  ],
  writeRefs: ["refs/heads/main"],
  maxTokenAgeSeconds: 60 * 60,
  cloudflareTokenCacheSeconds: 300,
} as const;

export const ObjectKey = Schema.String.check(
  Schema.isPattern(
    /^(?:products|latest|notary|candidates|releases|rehearsals|proofs)\/[A-Za-z0-9@._/-]{1,400}$/u,
  ),
).pipe(Schema.brand("ObjectKey"));
export type ObjectKey = typeof ObjectKey.Type;

export const objectKey = (value: string) => Schema.decodeUnknownSync(ObjectKey)(value);

export const CreatedUpload = Schema.Struct({ uploadId: Schema.String });
export const UploadedPart = Schema.Struct({ partNumber: Schema.Int, etag: Schema.String });
export type UploadedPart = typeof UploadedPart.Type;
export const CompletedUpload = Schema.Struct({ parts: Schema.Array(UploadedPart) });
export const ListedObjects = Schema.Struct({
  keys: Schema.Array(
    Schema.Struct({ key: Schema.String, size: Schema.Int, uploaded: Schema.String }),
  ),
  cursor: Schema.optional(Schema.String),
});
export type ListedObjects = typeof ListedObjects.Type;

export const StoreRefusal = Schema.Struct({ error: Schema.String });

export type Permission = "read" | "write";
