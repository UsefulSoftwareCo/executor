import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.text.example.test";
const documentUrl = `${origin}/openapi.json`;
const sentinel = "SENTINEL-7f3a";
const json = { "application/json": { schema: { type: "object" } } };

const documents: Record<string, unknown> = {
  version: {
    openapi: `9.9.9-${sentinel}`,
    info: { title: "Text", version: "1" },
    servers: [{ url: origin }],
    paths: {
      "/items": { get: { operationId: "listItems", responses: { "200": { description: "OK" } } } },
    },
  },
  reference: {
    openapi: "3.1.0",
    info: { title: "Text", version: "1" },
    servers: [{ url: origin }],
    paths: {
      [`/${sentinel}`]: {
        get: {
          operationId: `get${sentinel.replace("-", "")}`,
          responses: {
            "200": {
              description: "OK",
              content: {
                "application/json": { schema: { $ref: `#/components/schemas/${sentinel}` } },
              },
            },
          },
        },
      },
    },
  },
  origin: {
    openapi: "3.1.0",
    info: { title: "Text", version: "1" },
    servers: [{ url: `https://${sentinel.toLowerCase()}.example.test` }],
    paths: {
      "/items": { get: { operationId: "listItems", responses: { "200": { description: "OK" } } } },
    },
  },
};

const serving = (document: unknown): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    Effect.sync(() =>
      HttpClientResponse.fromWeb(
        request,
        request.url === documentUrl ? Response.json(document) : Response.json({ ok: true }),
      ),
    ),
  );

const redirecting: HttpClient.HttpClient = HttpClient.make((request) =>
  Effect.sync(() =>
    HttpClientResponse.fromWeb(
      request,
      new Response(null, {
        status: 302,
        headers: { location: `https://${sentinel.toLowerCase()}.example.test/openapi.json` },
      }),
    ),
  ),
);

const server = <E, R>(parts: Layer.Layer<never, E, R>) =>
  parts.pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "text-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

const fetched = OpenApi.tools({
  prefix: "fetched",
  description: "A part whose fetched document fails.",
  source: { url: documentUrl },
  allowedOrigin: origin,
});

const sibling = OpenApi.tools({
  prefix: "fine",
  description: "An ordinary document.",
  source: {
    document: {
      openapi: "3.1.0",
      info: { title: "Fine", version: "1" },
      servers: [{ url: origin }],
      paths: {
        "/orders": {
          get: {
            operationId: "listOrders",
            responses: { "200": { description: "OK", content: json } },
          },
        },
      },
    },
  },
  allowedOrigin: origin,
});

const listed = (test: Testing.TestApp) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
          "x-executor-call": JSON.stringify({
            kind: "internal",
            via: "listing",
            readsUnavailableParts: true,
          }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      { as: "ada" },
    );
    return yield* Effect.promise(() => response.text());
  });

const cases: ReadonlyArray<readonly [string, HttpClient.HttpClient]> = [
  ["an unsupported version string", serving(documents["version"])],
  ["a reference it does not declare", serving(documents["reference"])],
  ["a server on another origin", serving(documents["origin"])],
  ["an address that redirects to another origin", redirecting],
];

for (const [what, http] of cases) {
  it.effect(
    `a fetched document with ${what} fails its listing without repeating the document's text, alone or beside a sibling`,
    () =>
      Effect.gen(function* () {
        const alone = yield* listed(yield* Testing.make(server(fetched), { http, print: "none" }));
        expect(alone, "the listing fails").toContain('"error"');
        expect(alone, "the failure is in Executor's own words").not.toContain(sentinel);
        expect(alone.toLowerCase()).not.toContain(sentinel.toLowerCase());
        const beside = yield* listed(
          yield* Testing.make(server(Layer.mergeAll(fetched, sibling)), { http, print: "none" }),
        );
        expect(beside, "the sibling lists").toContain("fine.listOrders");
        expect(beside, "the failing part is marked").toContain("fetched.unavailable");
        expect(beside.toLowerCase(), "the marker is in Executor's own words").not.toContain(
          sentinel.toLowerCase(),
        );
      }),
  );
}
