import { assetsVendorStore, type AssetsLike } from "@executor-js/apps-host/stores/assets";
import {
  r2PlatformVendorStore,
  type R2BucketLike,
  type VendorStoreShape,
} from "@executor-js/apps-host/stores/r2";
import { Effect, Option } from "effect";

export const keptVendorSets = (store: R2BucketLike, deployed: AssetsLike): VendorStoreShape => {
  const kept = r2PlatformVendorStore(store, "publisher");
  const shipped = assetsVendorStore(deployed);
  const fromThisDeploy = (key: string) =>
    shipped
      .get(key)
      .pipe(
        Effect.tap((found) => (Option.isSome(found) ? kept.put(key, found.value) : Effect.void)),
      );
  return {
    put: (key, content) => shipped.put(key, content),
    get: (key) =>
      kept
        .get(key)
        .pipe(
          Effect.flatMap((found) =>
            Option.isSome(found) ? Effect.succeed(found) : fromThisDeploy(key),
          ),
        ),
    has: (key) =>
      kept
        .has(key)
        .pipe(
          Effect.flatMap((known) =>
            known ? Effect.succeed(true) : Effect.map(fromThisDeploy(key), Option.isSome),
          ),
        ),
    list: kept.list,
    remove: () =>
      Effect.fail(new Error("A kept vendor set is removed only by the deploy pipeline")),
    nameOf: kept.nameOf,
  };
};
