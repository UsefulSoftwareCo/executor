import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";

/**
 * Effect's `HttpClient` sending every request with `send`: the app host's fetch for one call into
 * an app, which addresses `http://app.internal` and must never reach the network.
 *
 * `FetchHttpClient.layer` is one shared value, and a layer is built once per memo map, which a
 * provided effect shares with the runtime it runs in. In a worker whose runtime already built it
 * with the global `fetch` (for telemetry, billing and the rest), providing it again reuses that
 * copy and ignores `send`, so `Layer.fresh` builds this one with `send` every time.
 */
export const throughHost = (send: typeof globalThis.fetch) =>
  Layer.fresh(FetchHttpClient.layer).pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, send)),
  );
