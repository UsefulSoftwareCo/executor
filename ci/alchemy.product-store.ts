import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect } from "effect";
import { productStoreOrigin, productStoreStack } from "./src/contracts/product-store.ts";
import ProductStoreLive from "./src/implementation/product-store-worker.ts";
import { ProductStoreWorker, ReleaseProducts } from "./src/infrastructure/product-store.ts";

export default Alchemy.Stack(
  productStoreStack,
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const bucket = yield* ReleaseProducts;
    const worker = yield* ProductStoreWorker;
    return { origin: productStoreOrigin, bucket: bucket.bucketName, worker: worker.workerName };
  }).pipe(Effect.provide(ProductStoreLive)),
);
