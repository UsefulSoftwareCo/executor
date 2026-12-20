import * as Cloudflare from "alchemy/Cloudflare";
import {
  expiringPrefixes,
  incompleteUploadRetentionDays,
  productBucketName,
  productRetentionDays,
  recordRetentionDays,
  storePrefixes,
} from "../contracts/product-store.ts";

const days = (count: number) => count * 24 * 60 * 60;

export const ReleaseProducts = Cloudflare.R2.Bucket("ReleaseProducts", {
  name: productBucketName,
  lifecycleRules: [
    ...expiringPrefixes.map((prefix) => ({
      id: `expire-${prefix.replace("/", "")}`,
      prefix,
      deleteObjectsTransition: {
        condition: { type: "Age" as const, maxAge: days(productRetentionDays) },
      },
    })),
    {
      id: "expire-release-records",
      prefix: storePrefixes.releases,
      deleteObjectsTransition: {
        condition: { type: "Age" as const, maxAge: days(recordRetentionDays) },
      },
    },
    {
      id: "abort-multipart",
      abortMultipartUploadsTransition: {
        condition: { type: "Age" as const, maxAge: days(incompleteUploadRetentionDays) },
      },
    },
  ],
});

export class ProductStoreWorker extends Cloudflare.Worker<ProductStoreWorker, {}>()(
  "ProductStoreWorker",
) {}
