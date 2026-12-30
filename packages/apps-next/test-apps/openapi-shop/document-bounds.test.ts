import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.bounds.example.test";
const documentUrl = `${origin}/openapi.yaml`;
const json = { "application/json": { schema: { type: "object" } } };

const app = (source: { readonly url: string } | { readonly document: unknown }) =>
  OpenApi.tools({
    prefix: "bounds",
    description: "A document built to expand far past its own size.",
    source,
    allowedOrigin: origin,
  }).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "bounds-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

const listing = (test: Testing.TestApp) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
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
    const answer = (yield* Effect.promise(() => response.json())) as {
      readonly result?: { readonly tools?: ReadonlyArray<{ readonly name: string }> };
      readonly error?: { readonly message: string };
    };
    return {
      tools: (answer.result?.tools ?? []).map((tool) => tool.name),
      error: answer.error?.message ?? "",
    };
  });

const serving = (text: string): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    Effect.sync(() =>
      HttpClientResponse.fromWeb(
        request,
        request.url === documentUrl
          ? new Response(text, { headers: { "content-type": "application/yaml" } })
          : Response.json({ ok: true }),
      ),
    ),
  );

const operation = (operationId: string) => ({
  get: {
    operationId,
    responses: { "200": { description: "OK", content: json } },
  },
});

it.effect(
  "a YAML document whose aliases repeat one large string past the expansion bound is refused before it is expanded",
  () =>
    Effect.gen(function* () {
      const big = "A".repeat(1_000_000);
      const aliases = Array.from({ length: 120 }, () => "    - *big").join("\n");
      const text = [
        "openapi: 3.1.0",
        "info: {title: Bounds, version: '1'}",
        `servers: [{url: '${origin}'}]`,
        `x-big: &big "${big}"`,
        "x-many:",
        "  copies:",
        aliases,
        "paths:",
        "  /items:",
        "    get:",
        "      operationId: listItems",
        "      responses: {'200': {description: OK}}",
      ].join("\n");
      expect(text.length).toBeLessThan(2_000_000);
      const test = yield* Testing.make(app({ url: documentUrl }), {
        http: serving(text),
        print: "none",
      });
      const listed = yield* listing(test);
      expect(listed.tools).toEqual([]);
      expect(listed.error).toMatch(/expands past/);
    }),
);

it.effect(
  "a document whose references fan out past the walk's bound is refused rather than expanded",
  () =>
    Effect.gen(function* () {
      const levels = 24;
      const responses: Record<string, unknown> = {};
      for (let level = 0; level < levels; level++)
        responses[`R${level}`] = {
          description: `level ${level}`,
          links:
            level + 1 === levels
              ? {}
              : {
                  left: { $ref: `#/components/responses/R${level + 1}` },
                  right: { $ref: `#/components/responses/R${level + 1}` },
                },
        };
      const document = {
        openapi: "3.1.0",
        info: { title: "Bounds", version: "1" },
        servers: [{ url: origin }],
        paths: {
          "/items": {
            get: {
              operationId: "listItems",
              responses: { "200": { $ref: "#/components/responses/R0" } },
            },
          },
        },
        components: { responses },
      };
      const test = yield* Testing.make(app({ document }), {
        http: serving(""),
        print: "none",
      });
      const listed = yield* listing(test);
      expect(listed.tools).toEqual([]);
      expect(listed.error).toMatch(/references expand past/);
    }),
);

it.effect(
  "a document with more operations than one list may hold is refused before compiling",
  () =>
    Effect.gen(function* () {
      const paths: Record<string, unknown> = {};
      for (let index = 0; index < 10_001; index++)
        paths[`/items/${index}`] = operation(`item${index}`);
      const document = {
        openapi: "3.1.0",
        info: { title: "Bounds", version: "1" },
        servers: [{ url: origin }],
        paths,
      };
      const test = yield* Testing.make(app({ document }), {
        http: serving(""),
        print: "none",
      });
      const listed = yield* listing(test);
      expect(listed.tools).toEqual([]);
      expect(listed.error).toMatch(/10,001 operations/);
    }),
);

const deepText = (levels: number) => `${'{"inner":'.repeat(levels)}"leaf"${"}".repeat(levels)}`;

const nested = (levels: number, wrap: (inner: unknown) => unknown, leaf: unknown) => {
  let value = leaf;
  for (let level = 0; level < levels; level++) value = wrap(value);
  return value;
};

it.effect("a document nested deeper than the bound is refused before it is compiled", () =>
  Effect.gen(function* () {
    const schema = nested(5_000, (inner) => ({ type: "object", properties: { next: inner } }), {
      type: "string",
    });
    const document = {
      openapi: "3.1.0",
      info: { title: "Bounds", version: "1" },
      servers: [{ url: origin }],
      paths: {
        "/items": {
          get: {
            operationId: "listItems",
            responses: {
              "200": { description: "OK", content: { "application/json": { schema } } },
            },
          },
        },
      },
    };
    const test = yield* Testing.make(app({ document }), { http: serving(""), print: "none" });
    const listed = yield* listing(test);
    expect(listed.tools).toEqual([]);
    expect(listed.error).toMatch(/nests deeper than 256 levels/);
  }),
);

it.effect("a fetched document whose extension nests deeper than the bound is refused", () =>
  Effect.gen(function* () {
    const text = `{"openapi":"3.0.3","info":{"title":"Bounds","version":"1"},"servers":[{"url":${JSON.stringify(origin)}}],"x-deep":${deepText(10_000)},"paths":{"/items":{"get":{"operationId":"listItems","responses":{"200":{"description":"OK"}}}}}}`;
    const test = yield* Testing.make(app({ url: documentUrl }), {
      http: serving(text),
      print: "none",
    });
    const listed = yield* listing(test);
    expect(listed.tools).toEqual([]);
    expect(listed.error).toMatch(/nests deeper than 256 levels/);
  }),
);

it.effect("an answer nested deeper than the bound fails the call instead of the part", () =>
  Effect.gen(function* () {
    const document = {
      openapi: "3.1.0",
      info: { title: "Bounds", version: "1" },
      servers: [{ url: origin }],
      paths: {
        "/items": {
          get: {
            operationId: "listItems",
            responses: { "200": { description: "OK", content: json } },
          },
        },
      },
    };
    const deep = deepText(6_000);
    const http = HttpClient.make((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          new Response(deep, { headers: { "content-type": "application/json" } }),
        ),
      ),
    );
    const test = yield* Testing.make(app({ document }), { http, print: "none" });
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "bounds.listItems",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "bounds.listItems",
            arguments: {},
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      { as: "ada" },
    );
    const answer = (yield* Effect.promise(() => response.json())) as {
      readonly result?: {
        readonly isError?: boolean;
        readonly content?: ReadonlyArray<{ readonly text?: string }>;
      };
    };
    expect(answer.result?.isError, JSON.stringify(answer).slice(0, 300)).toBe(true);
    expect(answer.result?.content?.[0]?.text).toMatch(/nests deeper than 256 levels/);
  }),
);

it.effect(
  "a part whose document has a schema 10,000 levels deep is refused, and its sibling part still lists its tools",
  () =>
    Effect.gen(function* () {
      const schemaText = `${'{"type":"object","properties":{"next":'.repeat(10_000)}{"type":"string"}${"}}".repeat(10_000)}`;
      const text = `{"openapi":"3.1.0","info":{"title":"Deep","version":"1"},"servers":[{"url":${JSON.stringify(origin)}}],"paths":{"/items":{"get":{"operationId":"listItems","responses":{"200":{"description":"OK","content":{"application/json":{"schema":${schemaText}}}}}}}}}`;
      const sibling = {
        openapi: "3.1.0",
        info: { title: "Sibling", version: "1" },
        servers: [{ url: origin }],
        paths: { "/orders": operation("listOrders") },
      };
      const both = Layer.mergeAll(
        OpenApi.tools({
          prefix: "deep",
          description: "A document nested far past the bound.",
          source: { url: documentUrl },
          allowedOrigin: origin,
        }),
        OpenApi.tools({
          prefix: "fine",
          description: "An ordinary document.",
          source: { document: sibling },
          allowedOrigin: origin,
        }),
      ).pipe(
        Layer.provide(
          McpServer.layerHttpRequestScoped({
            name: "bounds-tools",
            version: "1.0.0",
            path: "/mcp",
            protocols: [McpProtocol.v2026_07_28],
          }),
        ),
      );
      const test = yield* Testing.make(both, { http: serving(text), print: "none" });
      const listed = yield* listing(test);
      expect(listed.error, "the listing itself answers").toBe("");
      expect(listed.tools, "the sibling's tool is listed and the deep part's are not").toEqual([
        "fine.listOrders",
      ]);
      const internal = yield* test.fetch(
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
      const marked = (yield* Effect.promise(() => internal.json())) as {
        readonly result?: {
          readonly tools?: ReadonlyArray<{ readonly name: string; readonly _meta?: unknown }>;
        };
      };
      const marker = (marked.result?.tools ?? []).find((tool) => tool.name === "deep.unavailable");
      expect(marker, "the deep part is marked unavailable to Executor").toBeDefined();
      expect(marker?._meta).toMatchObject({
        "io.executor/unavailable": { prefix: "deep", kind: "failed" },
      });
    }),
);
