import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

const fetchTransport = Effect.runSync(
  Effect.service(HttpClient.HttpClient).pipe(Effect.provide(FetchHttpClient.layer)),
);

export const hostHttpClient = (send: typeof globalThis.fetch): HttpClient.HttpClient =>
  HttpClient.transformResponse(fetchTransport, Effect.provideService(FetchHttpClient.Fetch, send));
