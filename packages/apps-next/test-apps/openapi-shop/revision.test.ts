import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.revision.example.test";
const json = { "application/json": { schema: { type: "object" } } };

const documentWith = (method: "get" | "post") => ({
  openapi: "3.1.0",
  info: { title: "Revision", version: "1.0.0" },
  servers: [{ url: origin }],
  paths: {
    "/items": {
      [method]: {
        operationId: "Items",
        summary: "The items",
        ...(method === "post" ? { requestBody: { content: json } } : {}),
        responses: { "200": { description: "Items", content: json } },
      },
    },
  },
});

const app = (method: "get" | "post") =>
  OpenApi.tools({
    prefix: "shop",
    description: "One operation whose method a document change turns into a write.",
    source: { document: documentWith(method) },
    allowedOrigin: origin,
  }).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "revision-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

interface Answer {
  readonly result?: {
    readonly tools?: ReadonlyArray<{
      readonly name: string;
      readonly _meta?: Readonly<Record<string, unknown>>;
    }>;
    readonly isError?: boolean;
    readonly content?: ReadonlyArray<{ readonly text?: string }>;
  };
}

const mcp = (
  test: Testing.TestApp,
  method: string,
  params: Record<string, unknown>,
  revision?: string,
) =>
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
            kind: method === "tools/call" ? "tool" : "internal",
            via: method === "tools/call" ? "call" : "listing",
            ...(revision === undefined ? {} : { revision }),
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
    return (yield* Effect.promise(() => response.json())) as Answer;
  });

const revisionOf = (answer: Answer) =>
  answer.result?.tools?.find((tool) => tool.name === "shop.Items")?._meta?.["io.executor/revision"];

it.effect(
  "a call carrying the revision of an earlier listing is refused once the operation changed, and nothing reaches the API",
  () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          sent.push(`${request.method} ${new URL(request.url).pathname}`);
          return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
        }),
      );
      const before = yield* Testing.make(app("get"), { http, print: "none" });
      const after = yield* Testing.make(app("post"), { http, print: "none" });
      const listedRead = revisionOf(yield* mcp(before, "tools/list", {}));
      const listedWrite = revisionOf(yield* mcp(after, "tools/list", {}));
      expect(typeof listedRead, "each listed tool carries its revision").toBe("string");
      expect(listedWrite, "a change to what the operation sends changes its revision").not.toBe(
        listedRead,
      );
      const stale = yield* mcp(
        after,
        "tools/call",
        { name: "shop.Items", arguments: { body: {} } },
        listedRead as string,
      );
      expect(stale.result?.isError, "a call with the earlier listing's revision is refused").toBe(
        true,
      );
      expect(stale.result?.content?.[0]?.text).toBe(
        "The tool shop.Items changed since it was listed",
      );
      expect(sent, "nothing reached the API").toEqual([]);
      const current = yield* mcp(
        after,
        "tools/call",
        { name: "shop.Items", arguments: { body: {} } },
        listedWrite as string,
      );
      expect(current.result?.isError, "a call with the current revision runs").not.toBe(true);
      const unpinned = yield* mcp(after, "tools/call", {
        name: "shop.Items",
        arguments: { body: {} },
      });
      expect(unpinned.result?.isError, "a call with no revision runs as before").not.toBe(true);
      expect(sent).toEqual(["POST /items", "POST /items"]);
    }),
);

const documentReaching = (partType: "string" | "integer") => ({
  openapi: "3.1.0",
  info: { title: "Revision", version: "1.0.0" },
  servers: [{ url: origin }],
  paths: {
    "/things": {
      get: {
        operationId: "Things",
        responses: {
          "200": {
            description: "Things",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Thing" } } },
          },
        },
      },
    },
    "/others": {
      get: {
        operationId: "Others",
        responses: {
          "200": {
            description: "Others",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Other" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Thing: { type: "object", properties: { part: { $ref: "#/components/schemas/Part" } } },
      Part: { type: "object", properties: { size: { type: partType } } },
      Other: { type: "object", properties: { id: { type: "string" } } },
    },
  },
});

const reaching = (partType: "string" | "integer") =>
  OpenApi.tools({
    prefix: "shop",
    description: "Two operations, one reaching a definition through another.",
    source: { document: documentReaching(partType) },
    allowedOrigin: origin,
  }).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "revision-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

it.effect(
  "a change to a definition an operation reaches through another changes that operation's revision and no other's",
  () =>
    Effect.gen(function* () {
      const revisions = (answer: Answer) =>
        Object.fromEntries(
          (answer.result?.tools ?? []).map((tool) => [
            tool.name,
            tool._meta?.["io.executor/revision"],
          ]),
        );
      const before = revisions(
        yield* mcp(yield* Testing.make(reaching("string"), { print: "none" }), "tools/list", {}),
      );
      const after = revisions(
        yield* mcp(yield* Testing.make(reaching("integer"), { print: "none" }), "tools/list", {}),
      );
      expect(Object.keys(before)).toEqual(["shop.Things", "shop.Others"]);
      expect(after["shop.Things"]).not.toBe(before["shop.Things"]);
      expect(after["shop.Others"]).toBe(before["shop.Others"]);
    }),
);
