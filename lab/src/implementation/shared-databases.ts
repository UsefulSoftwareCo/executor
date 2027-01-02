import { layerLocalRuntime, Runtime } from "@alchemy.run/cloudflare-runtime/core";
import { R2Bucket } from "@alchemy.run/cloudflare-runtime/core/bindings";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ConfigProvider, Effect, Layer } from "effect";
import { freshConnectionHttpClient } from "./fresh-connections.ts";

// external: alchemy dev runs each of Cloud's Workers in a workerd of its own, and all of them open the same cache database and, with a bucket, the same R2 database. workerd opens them without waiting for a lock: while one creates a database, or recovers one that nobody has open, every other ends with SQLITE_BUSY. Neither happens while a process has the database open.
export const holdSharedDatabases = (options: { readonly storage: string; readonly home: string }) =>
  Effect.gen(function* () {
    const runtime = yield* Layer.build(
      layerLocalRuntime({ directory: options.storage }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, freshConnectionHttpClient)),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({ CLOUDFLARE_RUNTIME_HOME: options.home }),
          ),
        ),
      ),
    );
    yield* Runtime.use((engine) =>
      engine.start({
        name: "lab-shared-databases",
        compatibilityDate: "2026-07-30",
        compatibilityFlags: [],
        modules: [
          {
            name: "main.js",
            type: "ESModule",
            content: "export default { fetch: () => new Response(null) };",
          },
        ],
        bindings: [R2Bucket.local({ binding: "BUCKET" })],
      }),
    ).pipe(Effect.provideContext(runtime));
  });
