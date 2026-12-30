import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as Cloudflare from "alchemy/Cloudflare";
import {
  proofBucketName,
  proofRetentionDays,
  unsealedUploadRetentionDays,
} from "../contracts/proof-store.ts";
import {
  scoreboardSitePrefix,
  scoreboardSiteRetentionDays,
} from "../contracts/scoreboard-store.ts";

export const ProofBundles = Cloudflare.R2.Bucket("ProofBundles", {
  name: proofBucketName,
  lifecycleRules: [
    {
      id: "expire-bundles",
      prefix: "bundles/",
      deleteObjectsTransition: {
        condition: { type: "Age", maxAge: proofRetentionDays * 24 * 60 * 60 },
      },
    },
    {
      id: "expire-unsealed-uploads",
      prefix: "pending/",
      deleteObjectsTransition: {
        condition: { type: "Age", maxAge: unsealedUploadRetentionDays * 24 * 60 * 60 },
      },
    },
    {
      id: "expire-scoreboard-renders",
      prefix: scoreboardSitePrefix,
      deleteObjectsTransition: {
        condition: { type: "Age", maxAge: scoreboardSiteRetentionDays * 24 * 60 * 60 },
      },
    },
    {
      id: "abort-multipart",
      abortMultipartUploadsTransition: {
        condition: { type: "Age", maxAge: unsealedUploadRetentionDays * 24 * 60 * 60 },
      },
    },
  ],
});

export class ProofStore extends Cloudflare.Worker<ProofStore, {}>()("ProofStore") {}

export const traceViewerDirectory = () =>
  join(
    dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")),
    "lib/vite/traceViewer",
  );

export const traceViewerHeaders = [
  "/trace/*",
  "  X-Robots-Tag: noindex, nofollow",
  "  Referrer-Policy: no-referrer",
  "  X-Content-Type-Options: nosniff",
  "  Cache-Control: public, max-age=3600",
  "",
].join("\n");
