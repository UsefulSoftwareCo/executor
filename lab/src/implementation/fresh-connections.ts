import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Agent } from "undici";

const neverReused = new Agent({ pipelining: 0 });

export const freshConnectionFetch: typeof globalThis.fetch = (input, init) => {
  const onItsOwnConnection = { ...init, dispatcher: neverReused };
  return globalThis.fetch(input, onItsOwnConnection);
};

export const freshConnectionHttpClient = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, freshConnectionFetch)),
);

export const freshConnectionHeaders = { connection: "close" } as const;
