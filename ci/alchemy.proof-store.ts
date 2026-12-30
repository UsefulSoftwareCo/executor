import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect } from "effect";
import { proofStoreOrigin, proofStoreStack } from "./src/contracts/proof-store.ts";
import ProofStoreLive from "./src/implementation/proof-store-worker.ts";
import { ProofBundles, ProofStore } from "./src/infrastructure/proof-store.ts";

export default Alchemy.Stack(
  proofStoreStack,
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const bucket = yield* ProofBundles;
    const worker = yield* ProofStore;
    return {
      origin: proofStoreOrigin,
      bucket: bucket.bucketName,
      worker: worker.workerName,
    };
  }).pipe(Effect.provide(ProofStoreLive)),
);
