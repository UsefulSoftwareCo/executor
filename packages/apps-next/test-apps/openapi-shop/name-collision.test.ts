import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.collide.example.test";
const json = { "application/json": { schema: { type: "object" } } };

const document = {
  openapi: "3.1.0",
  info: { title: "Collide", version: "1.0.0" },
  servers: [{ url: origin }],
  paths: {
    "/items": {
      get: {
        operationId: "Items",
        summary: "List items",
        responses: { "200": { description: "Items", content: json } },
      },
      post: {
        operationId: "Items",
        summary: "Create an item",
        requestBody: { content: json },
        responses: { "200": { description: "Created", content: json } },
      },
    },
    "/orders": {
      get: {
        operationId: "Orders",
        summary: "List orders",
        responses: { "200": { description: "Orders", content: json } },
      },
    },
  },
};

const app = (asked: Array<string>) =>
  OpenApi.tools({
    prefix: "collide",
    description: "Two operations share an operationId.",
    source: { document },
    allowedOrigin: origin,
    approval: ({ tool }) => {
      asked.push(tool);
      return undefined;
    },
  }).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "collide-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

const mcp = (test: Testing.TestApp, method: string, params: Record<string, unknown>) =>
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
    return (yield* Effect.promise(() => response.json())) as {
      readonly result?: {
        readonly tools?: ReadonlyArray<{
          readonly name: string;
          readonly annotations?: { readonly readOnlyHint?: boolean };
        }>;
        readonly isError?: boolean;
      };
    };
  });

it.effect(
  "two operations sharing an operationId list as two tools, and each name reads, approves and sends its own operation",
  () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const asked: Array<string> = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          sent.push(`${request.method} ${new URL(request.url).pathname}`);
          return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
        }),
      );
      const test = yield* Testing.make(app(asked), { http, print: "none" });
      const listed = (yield* mcp(test, "tools/list", {})).result?.tools ?? [];
      const items = listed.filter((tool) => tool.name !== "collide.Orders");
      expect(items, "the GET and the POST are both listed, under distinct names").toHaveLength(2);
      expect(new Set(items.map((tool) => tool.name)).size).toBe(2);
      const read = items.find((tool) => tool.annotations?.readOnlyHint === true);
      const write = items.find((tool) => tool.annotations?.readOnlyHint !== true);
      expect(read, "one of them is the read").toBeDefined();
      expect(write, "one of them is the write").toBeDefined();
      yield* mcp(test, "tools/call", { name: read!.name, arguments: {} });
      yield* mcp(test, "tools/call", { name: write!.name, arguments: { body: {} } });
      expect(sent, "the read's name sends the GET, and the write's name the POST").toEqual([
        "GET /items",
        "POST /items",
      ]);
      yield* mcp(test, "executor/approval", { name: read!.name, arguments: {} });
      yield* mcp(test, "executor/approval", { name: write!.name, arguments: { body: {} } });
      expect(asked, "the approval callback sees each tool by its listed name").toEqual([
        read!.name.slice("collide.".length),
        write!.name.slice("collide.".length),
      ]);
    }),
);
