import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { openapiToolNames } from "../src/openapi.ts";
import declarations from "./openapi-source.verifies.ts";

const origin = "https://docs.example.com";
const url = origin + "/schema.yaml";
const document = {
  openapi: "3.0.3",
  info: { title: "Catalog", version: "1" },
  servers: [{ url: "https://api.example.com" }],
  paths: { "/albums": { get: { responses: { "200": { description: "Albums" } } } } },
};

const discover = (status: number, locations: string[]) =>
  Effect.gen(function* () {
    const signal = new AbortController().signal;
    const requests: string[] = [];
    let cancelled = 0;
    const fetchDocument = async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      expect(init?.signal).toBe(signal);
      const location = locations[requests.length];
      requests.push(String(input));
      if (location === undefined) return Response.json(document);
      const body = new ReadableStream({
        cancel() {
          cancelled++;
        },
      });
      return new Response(body, { status, headers: { location } });
    };
    const result = yield* Effect.result(
      Effect.tryPromise(() =>
        openapiToolNames({
          source: { url },
          allowedOrigin: "https://api.example.com",
          methods: {},
          securitySchemes: {},
          oauth: [],
          signal,
          fetch: fetchDocument as typeof fetch,
        }),
      ),
    );
    expect(cancelled).toBe(locations.length);
    return { requests, result };
  });

tests(declarations, {
  redirects: property(
    { status: Schema.Literals([301, 302, 303, 307, 308]) },
    ({ status }) =>
      Effect.gen(function* () {
        const moved = yield* discover(status, [
          "/v2/schema.yaml",
          "personal.yaml",
          origin + "/latest.yaml",
        ]);
        expect(moved.requests).toEqual([
          url,
          origin + "/v2/schema.yaml",
          origin + "/v2/personal.yaml",
          origin + "/latest.yaml",
        ]);
        expect(moved.result).toMatchObject({ success: { tools: [{ path: "/albums" }] } });

        for (const location of [
          "//other.example.com/spec",
          "http://docs.example.com/spec",
          "https://user@docs.example.com/spec",
          "https://[",
          "",
        ]) {
          const blocked = yield* discover(status, [location]);
          expect(blocked.requests).toEqual([url]);
          expect(blocked.result._tag).toBe("Failure");
        }
        const loop = yield* discover(status, [url, url, url, url]);
        expect(loop.requests).toEqual([url, url, url, url]);
        expect(loop.result._tag).toBe("Failure");
      }),
    { runs: 8, regressions: { spotify: { status: 308 } } },
  ),
});
