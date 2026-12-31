import type { CatalogUpdateRecord } from "@executor-js/app-management/contracts/catalog-follow";
import type { Catalog } from "@executor-js/catalog/contracts";
import type { BlobStorage, StorageError } from "@executor-js/sdk/core";
import { Context, type Effect } from "effect";

export class HostedCatalog extends Context.Service<HostedCatalog, Catalog>()(
  "executor/hosted/Catalog",
) {}

export const HostedCatalogUpdates = Context.Reference<
  | {
      readonly feed: URL;
      readonly blobs: BlobStorage;
      readonly record: (id: string) => Effect.Effect<CatalogUpdateRecord | undefined, StorageError>;
    }
  | undefined
>("executor/hosted/CatalogUpdates", { defaultValue: () => undefined });

export const executorCatalogPackage = "executor";
