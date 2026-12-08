import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { throughHost } from "../src/node/host-fetch.ts";
import declarations from "./host-fetch.verifies.ts";

const answering = (who: string, seen: Array<string>): typeof globalThis.fetch =>
  (async (input: RequestInfo | URL) => {
    seen.push(`${who} ${new Request(input).url}`);
    return new Response(who);
  }) as typeof globalThis.fetch;

const runtimeAlreadyBuiltTheClient = FetchHttpClient.layer;

tests(declarations, {
  "calls-go-through-the-host": property(
    {
      method: Schema.Literals(["GET", "POST"]),
      path: Schema.Literals(["/mcp", "/api/notes", "/"]),
      builtBefore: Schema.Boolean,
    },
    ({ method, path, builtBefore }) =>
      Effect.gen(function* () {
        const seen: Array<string> = [];
        const call = HttpClient.execute(
          HttpClientRequest.make(method)(`http://app.internal${path}`),
        ).pipe(
          Effect.flatMap((response) => response.text),
          Effect.provide(throughHost(answering("host", seen))),
        );
        const answer = builtBefore
          ? yield* call.pipe(
              Effect.provide(
                runtimeAlreadyBuiltTheClient.pipe(
                  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, answering("global", seen))),
                ),
              ),
            )
          : yield* call;
        expect(answer).toBe("host");
        expect(seen).toEqual([`host http://app.internal${path}`]);
      }),
  ),
});
