import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { createAppHandler, hostContext } from "../src/host.ts";
import { defineApp } from "../src/index.ts";
import { liveOpenapiRouter, openapiToolNames } from "../src/openapi.ts";
import { skillCache } from "./skill-cache.ts";
import declarations from "./openapi-source.verifies.ts";

const origin = "https://docs.example.com";
const url = origin + "/schema.yaml";
const document = {
  openapi: "3.0.3",
  info: { title: "Catalog", version: "1" },
  servers: [{ url: "https://api.example.com" }],
  paths: {
    "/albums": { get: { operationId: "list", responses: { "200": { description: "Albums" } } } },
  },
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
          fetch: fetchDocument,
        }),
      ),
    );
    expect(cancelled).toBe(locations.length);
    return { requests, result };
  });

const call = { operation: "call", tool: "albums.list", input: {} };

const live = (
  fetchDocument: typeof fetch,
  fetchApi: typeof fetch = async () => {
    throw new Error("Unexpected API call");
  },
) =>
  Effect.gen(function* () {
    const store = yield* skillCache;
    const handler = createAppHandler(
      defineApp({}, async ({ signal }) => {
        const cache = store();
        return {
          tools: liveOpenapiRouter({
            source: { url: origin + "/private-path?token=private-query#private-fragment" },
            allowedOrigin: origin,
            methods: {},
            securitySchemes: {},
            oauth: [],
            signal,
            fetch: fetchApi,
            cache: {
              ...cache,
              get: (options) =>
                cache.get({
                  ...options,
                  load: (context) => options.load({ ...context, fetch: fetchDocument }),
                }),
            },
          }),
        };
      }),
    );
    return (command: typeof call | { operation: "inspect" }) =>
      Effect.promise(async () => {
        const request = new Request("https://app.invalid", {
          method: "POST",
          body: JSON.stringify(command),
        });
        const response = await handler(request, hostContext({ app: {}, user: {} }));
        return response.json();
      });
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
          "https://api.example.com/spec",
          "https://docs.example.com:8443/spec",
          "blob:https://docs.example.com/spec",
          "http://docs.example.com/spec",
          "https://user@docs.example.com/spec",
          "https://[",
          "",
        ]) {
          const blocked = yield* discover(status, [location]);
          expect(blocked.requests).toEqual([url]);
          expect(blocked.result).toMatchObject({
            failure: { cause: { reason: "source_fetch", status, sourceProblem: "redirect" } },
          });
        }
        const loop = yield* discover(status, [url, url, url, url]);
        expect(loop.requests).toEqual([url, url, url, url]);
        expect(loop.result).toMatchObject({
          failure: { cause: { reason: "source_fetch", status, sourceProblem: "redirect_limit" } },
        });
      }),
    {
      runs: 4,
      seed: 2681,
      regressions: {
        moved: { status: 301 },
        found: { status: 302 },
        seeOther: { status: 303 },
        temporary: { status: 307 },
        spotify: { status: 308 },
      },
    },
  ),
  destination: property(
    { version: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })) },
    ({ version }) =>
      Effect.gen(function* () {
        for (const path of [`/v${version}`, `/v${version + 1}`]) {
          const requests: string[] = [];
          const handle = yield* live(
            async (input) =>
              String(input).endsWith("/schema.yaml")
                ? Response.json({ ...document, servers: [{ url: "./api" }] })
                : new Response(null, { status: 308, headers: { location: path + "/schema.yaml" } }),
            async (input, init) => {
              requests.push(new Request(input, init).url);
              return Response.json([]);
            },
          );
          expect(yield* handle(call)).toMatchObject({ ok: true });
          expect(requests).toEqual([origin + path + "/api/albums"]);
        }
      }),
    { runs: 2, seed: 2676 },
  ),
  diagnostics: property(
    { status: Schema.Literals([403, 404, 503, 301, 204]) },
    ({ status }) =>
      Effect.gen(function* () {
        let cancelled = 0;
        const handle = yield* live(
          async () =>
            new Response(
              status === 204
                ? null
                : new ReadableStream({
                    start(controller) {
                      controller.enqueue(new TextEncoder().encode("private-body"));
                    },
                    cancel() {
                      cancelled++;
                    },
                  }),
              { status, headers: { location: "https://other.example.com/private-target" } },
            ),
        );
        for (const command of [{ operation: "inspect" } as const, call]) {
          const response = yield* handle(command);
          expect(response).toMatchObject({
            ok: false,
            error: {
              _tag: "HostEvaluationFailed",
              source: "service",
              errorName: "OpenapiError",
              code: "source_fetch",
              message: expect.stringContaining(
                `could not download the OpenAPI document from ${origin}. The server returned HTTP ${status}.`,
              ),
            },
          });
          expect(JSON.stringify(response)).not.toContain("private-");
        }
        expect(cancelled).toBe(status === 204 ? 0 : 2);
        const failed = yield* live(async () => {
          throw new Error("private-network-error");
        });
        const response = yield* failed({ operation: "inspect" });
        expect(response).toMatchObject({
          error: { code: "source_fetch", message: expect.stringContaining("No response arrived.") },
        });
        expect(JSON.stringify(response)).not.toContain("private-");
        const broken = yield* live(
          async () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new Error("private-read-error"));
                },
              }),
            ),
        );
        const unreadable = yield* broken({ operation: "inspect" });
        expect(unreadable).toMatchObject({
          error: { code: "source_fetch", message: expect.stringContaining("HTTP 200") },
        });
        expect(JSON.stringify(unreadable)).not.toContain("private-");

        const changing = yield* live(async () => {
          const cause = Object.assign(new Error("API changing"), { code: "EXECUTOR_API_CHANGING" });
          throw new Error("private-http-error", { cause });
        });
        const refused = yield* changing({ operation: "inspect" });
        expect(refused).toMatchObject({
          error: { source: "app", code: "EXECUTOR_API_CHANGING" },
        });
        expect(JSON.stringify(refused)).not.toContain("private-");

        const invalid = yield* live(async () => new Response("{bad json"));
        expect(yield* invalid({ operation: "inspect" })).toMatchObject({
          error: { code: "invalid_definition" },
        });
      }),
    {
      runs: 2,
      seed: 2409,
      regressions: {
        missing: { status: 404 },
        forbidden: { status: 403 },
        redirected: { status: 301 },
        empty: { status: 204 },
      },
    },
  ),
});
