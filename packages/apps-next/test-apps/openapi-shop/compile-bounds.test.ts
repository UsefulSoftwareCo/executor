import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Fiber, Layer, Stream } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

const origin = "https://api.compile.example.test";
const documentUrl = `${origin}/openapi.json`;
const json = { "application/json": { schema: { type: "object" } } };

const server = <E, R>(parts: Layer.Layer<never, E, R>) =>
  parts.pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "compile-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

const part = (prefix: string, source: { readonly url: string } | { readonly document: unknown }) =>
  OpenApi.tools({ prefix, description: `The ${prefix} part.`, source, allowedOrigin: origin });

const sibling = part("fine", {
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
});

const serving = (text: string, answer?: () => Response): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    Effect.sync(() =>
      HttpClientResponse.fromWeb(
        request,
        request.url === documentUrl
          ? new Response(text, { headers: { "content-type": "application/json" } })
          : (answer?.() ?? Response.json({ ok: true })),
      ),
    ),
  );

const rpc = (test: Testing.TestApp, method: string, params: Record<string, unknown>) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          "x-executor-call": JSON.stringify({
            kind: "internal",
            via: "listing",
            readsUnavailableParts: true,
          }),
          ...(typeof params["name"] === "string" ? { "mcp-name": params["name"] } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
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

const names = (text: string) =>
  ((JSON.parse(text) as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? []).map(
    (tool) => tool.name,
  );

const deepText = (levels: number) => `${'{"inner":'.repeat(levels)}"leaf"${"}".repeat(levels)}`;

it.effect(
  "a Path Item shared from components.pathItems by 10,001 paths counts as 10,001 operations",
  () =>
    Effect.gen(function* () {
      const paths: Record<string, unknown> = {};
      for (let index = 0; index < 10_001; index++)
        paths[`/items/${index}`] = { $ref: "#/components/pathItems/Item" };
      const document = {
        openapi: "3.1.0",
        info: { title: "Shared", version: "1" },
        servers: [{ url: origin }],
        paths,
        components: {
          pathItems: { Item: { get: { responses: { "200": { description: "OK" } } } } },
        },
      };
      const text = yield* rpc(
        yield* Testing.make(server(part("shared", { document })), { print: "none" }),
        "tools/list",
        {},
      );
      expect(text).toMatch(/10,001 operations/);
    }),
);

it.effect("OpenAPI 3.2 additionalOperations count toward the operation bound", () =>
  Effect.gen(function* () {
    const paths: Record<string, unknown> = {};
    for (let index = 0; index < 5_001; index++)
      paths[`/items/${index}`] = {
        get: { responses: { "200": { description: "OK" } } },
        additionalOperations: { COPY: { responses: { "200": { description: "OK" } } } },
      };
    const document = {
      openapi: "3.2.0",
      info: { title: "More", version: "1" },
      servers: [{ url: origin }],
      paths,
    };
    const text = yield* rpc(
      yield* Testing.make(server(part("more", { document })), { print: "none" }),
      "tools/list",
      {},
    );
    expect(text).toMatch(/10,002 operations/);
  }),
);

it.effect(
  "a chain of 10,000 distinct component schemas is refused while a sibling part lists",
  () =>
    Effect.gen(function* () {
      const schemas: Record<string, unknown> = {};
      for (let index = 0; index < 10_000; index++)
        schemas[`S${index}`] =
          index === 9_999
            ? { type: "string" }
            : {
                type: "object",
                properties: { next: { $ref: `#/components/schemas/S${index + 1}` } },
              };
      const document = {
        openapi: "3.1.0",
        info: { title: "Chain", version: "1" },
        servers: [{ url: origin }],
        paths: {
          "/items": {
            get: {
              operationId: "listItems",
              responses: {
                "200": {
                  description: "OK",
                  content: { "application/json": { schema: { $ref: "#/components/schemas/S0" } } },
                },
              },
            },
          },
        },
        components: { schemas },
      };
      const test6c = yield* Testing.make(
        server(Layer.mergeAll(part("chain", { document }), sibling)),
        { print: "none" },
      );
      const text = yield* rpc(test6c, "tools/list", {});
      expect(names(text), text.slice(0, 300)).toContain("fine.listOrders");
      expect(names(text)).toContain("chain.unavailable");
      expect(text, "the overflow is a compile failure the part answers").not.toContain(
        "Internal error",
      );
    }),
);

it.effect("a given document larger than the download bound is refused", () =>
  Effect.gen(function* () {
    const document = {
      openapi: "3.1.0",
      info: { title: "Big", version: "1", description: "x".repeat(41_000_000) },
      servers: [{ url: origin }],
      paths: {
        "/items": {
          get: { operationId: "listItems", responses: { "200": { description: "OK" } } },
        },
      },
    };
    const text = yield* rpc(
      yield* Testing.make(server(part("big", { document })), { print: "none" }),
      "tools/list",
      {},
    );
    expect(text).toMatch(/larger than 40 MB/);
  }),
);

it.effect("a YAML document nested 10,000 levels deep fails as a load failure, not a defect", () =>
  Effect.gen(function* () {
    const yaml = `openapi: 3.1.0\ninfo: {title: Deep, version: '1'}\nx-deep: ${"[".repeat(10_000)}1${"]".repeat(10_000)}\npaths: {}\n`;
    const http = HttpClient.make((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          new Response(yaml, { headers: { "content-type": "application/yaml" } }),
        ),
      ),
    );
    const text = yield* rpc(
      yield* Testing.make(server(part("yaml", { url: documentUrl })), { http, print: "none" }),
      "tools/list",
      {},
    );
    expect(text).not.toContain("Internal error");
    expect(text).toMatch(/could not be read/);
  }),
);

it.effect("YAML aliases of a non-ASCII string are measured in bytes as JSON writes them", () =>
  Effect.gen(function* () {
    const aliases = Array.from({ length: 20 }, () => "    - *big").join("\n");
    const yaml = [
      "openapi: 3.1.0",
      "info: {title: Bounds, version: '1'}",
      `servers: [{url: '${origin}'}]`,
      `x-big: &big "${"\\x01".repeat(1_000_000)}"`,
      "x-many:",
      "  copies:",
      aliases,
      "paths: {}",
    ].join("\n");
    const http = HttpClient.make((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          new Response(yaml, { headers: { "content-type": "application/yaml" } }),
        ),
      ),
    );
    const text = yield* rpc(
      yield* Testing.make(server(part("yaml", { url: documentUrl })), { http, print: "none" }),
      "tools/list",
      {},
    );
    expect(text).toMatch(/expands past 100 MB/);
  }),
);

const operationDocument = {
  openapi: "3.1.0",
  info: { title: "Calls", version: "1" },
  servers: [{ url: origin }],
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        responses: {
          "200": { description: "OK", content: json },
          "400": { description: "Bad", content: json },
        },
      },
    },
  },
};

it.effect("an answer whose body never finishes fails the call at the read deadline", () =>
  Effect.gen(function* () {
    const answer = () =>
      new Response(
        Stream.toReadableStream(
          Stream.concat(Stream.make(new TextEncoder().encode('{"a":')), Stream.never),
        ),
        { headers: { "content-type": "application/json" } },
      );
    const test = yield* Testing.make(server(part("calls", { document: operationDocument })), {
      http: serving("", answer),
      print: "none",
    });
    const calling = yield* Effect.forkChild(
      rpc(test, "tools/call", { name: "calls.listItems", arguments: {} }),
    );
    for (let step = 0; step < 200 && calling.pollUnsafe() === undefined; step++) {
      yield* TestClock.adjust("5 seconds");
      yield* Effect.sleep("10 millis").pipe(TestClock.withLive);
    }
    const text = yield* Fiber.join(calling);
    expect(text).toContain('"isError":true');
  }),
);

it.effect("a declared error body nested past the bound fails the call, not the part", () =>
  Effect.gen(function* () {
    const answer = () =>
      new Response(deepText(6_000), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    const test = yield* Testing.make(server(part("calls", { document: operationDocument })), {
      http: serving("", answer),
      print: "none",
    });
    const text = yield* rpc(test, "tools/call", { name: "calls.listItems", arguments: {} });
    expect(text).not.toContain("Internal error");
    expect(text).toContain('"isError":true');
  }),
);
