import { expect } from "@effect/vitest";
import { freshConnectionFetch, freshConnectionHttpClient, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { startOneRequestServer } from "../src/implementation/one-request-server.ts";
import declarations from "./fresh-connections.verifies.ts";

const Via = Schema.Literals(["fetch", "client"]);

tests(declarations, {
  "never-reused": property(
    { order: Schema.Array(Via).check(Schema.isBetweenLength(2, 6)) },
    ({ order }) =>
      Effect.gen(function* () {
        const paths = order.map((_, index) => `/answer-${index}`);
        const server = yield* startOneRequestServer(
          Object.fromEntries(paths.map((path) => [path, { type: "text/plain", body: path }])),
        );
        const client = yield* HttpClient.HttpClient;
        const bodies = yield* Effect.forEach(order, (via, index) =>
          via === "fetch"
            ? Effect.promise(() =>
                freshConnectionFetch(`${server.url}${paths[index]}`).then(
                  (response) => response.text(),
                  (error: unknown) => `refused: ${String(error)}`,
                ),
              )
            : client.get(`${server.url}${paths[index]}`).pipe(
                Effect.flatMap((response) => response.text),
                Effect.orElseSucceed(() => "refused"),
              ),
        );
        expect(bodies).toEqual(paths);
        expect(yield* server.exchanges).toEqual(
          paths.map((path, index) => ({ path, connection: index + 1, answer: "served" })),
        );
      }).pipe(Effect.provide(freshConnectionHttpClient)),
    { runs: 4 },
  ),
});
