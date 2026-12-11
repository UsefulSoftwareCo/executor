import { Schema } from "effect";
import { BundlePath, Sha256 } from "./proof-manifest.ts";

export const proofStoreStack = "executor-proof-store";
export const proofStoreStage = "shared";
export const proofStoreZone = "executor.engineering";
export const proofStoreHost = `proof.${proofStoreZone}`;
export const proofStoreOrigin = `https://${proofStoreHost}`;
export const proofBucketName = "executor-proof-bundles";
export const proofWorkerName = "executor-proof-store";

export const proofRetentionDays = 30;
export const unsealedUploadRetentionDays = 1;

export const proofLimits = {
  maxFileBytes: 50 * 1024 * 1024,
  maxBundleBytes: 250 * 1024 * 1024,
  maxFiles: 400,
  maxManifestBytes: 8 * 1024 * 1024,
} as const;

export const BundleToken = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)).pipe(
  Schema.brand("BundleToken"),
);
export type BundleToken = typeof BundleToken.Type;

export const bundleKey = (token: BundleToken, path: string) => `bundles/${token}/${path}`;
export const pendingKey = (token: BundleToken) => `pending/${token}.json`;
export const sealedKey = (token: BundleToken) => bundleKey(token, "manifest.json");

export const bundleUrl = (token: BundleToken) => `${proofStoreOrigin}/b/${token}/`;
export const bundleFileUrl = (token: BundleToken, path: string) =>
  `${bundleUrl(token)}${path.split("/").map(encodeURIComponent).join("/")}`;
export const traceViewerPath = "/trace/index.html";
export const traceViewerUrl = (token: BundleToken, path: string) =>
  `${proofStoreOrigin}${traceViewerPath}?trace=${encodeURIComponent(bundleFileUrl(token, path))}`;

export const githubOidcIssuer = "https://token.actions.githubusercontent.com";
export const githubOidcKeys = `${githubOidcIssuer}/.well-known/jwks`;
export const proofOidcAudience = proofStoreOrigin;

export const proofUploadPolicy = {
  repository: "UsefulSoftwareCo/executor-next",
  repositoryId: "1375566752",
  repositoryOwnerId: "283281052",
  workflowPrefix: "UsefulSoftwareCo/executor-next/.github/workflows/",
  pullRequestWorkflows: [".github/workflows/proof.yml"],
  mainlineWorkflows: [".github/workflows/proof.yml"],
  mainlineBranches: ["main"],
  maxTokenAgeSeconds: 60 * 60,
} as const;

export const GithubOidcClaims = Schema.Struct({
  repository: Schema.String,
  repository_id: Schema.String,
  repository_owner_id: Schema.String,
  ref: Schema.String,
  sha: Schema.String,
  run_id: Schema.String,
  run_attempt: Schema.String,
  event_name: Schema.String,
  job_workflow_ref: Schema.String,
  workflow_ref: Schema.String,
  runner_environment: Schema.String,
});
export type GithubOidcClaims = typeof GithubOidcClaims.Type;

export const UploadFile = Schema.Struct({ path: BundlePath, sha256: Sha256, bytes: Schema.Int });

export const CreatedBundle = Schema.Struct({
  token: BundleToken,
  url: Schema.String,
  files: Schema.Array(UploadFile),
});
export type CreatedBundle = typeof CreatedBundle.Type;

export const SealedBundle = Schema.Struct({
  token: BundleToken,
  url: Schema.String,
  bytes: Schema.Int,
  files: Schema.Int,
});
export type SealedBundle = typeof SealedBundle.Type;

export const PendingBundle = Schema.Struct({
  runId: Schema.String,
  runAttempt: Schema.String,
  createdAt: Schema.String,
  manifest: Schema.String,
});
export type PendingBundle = typeof PendingBundle.Type;

export const Refusal = Schema.Struct({ error: Schema.String });
