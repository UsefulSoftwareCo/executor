import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.paths.example.test";
const json = { "application/json": { schema: { type: "object" } } };

const document = {
  openapi: "3.1.0",
  info: { title: "Paths", version: "1.0.0" },
  servers: [{ url: `${origin}/v1` }],
  paths: {
    "/items/{id}": {
      get: {
        operationId: "getItem",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Item", content: json } },
      },
    },
  },
};

const app = OpenApi.tools({
  prefix: "paths",
  description: "One operation with a path parameter.",
  source: { document },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "paths-tools",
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
        readonly content?: ReadonlyArray<{ readonly text?: string }>;
      };
    };
  });

it.effect(
  "a path value that would leave its operation's path, such as .. or ., is refused and nothing is sent; values the path encodes stay inside it on the API's own origin, so the request builder's origin check and the check before the author's client are backstops that no path value reaches",
  () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          sent.push(request.url);
          return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
        }),
      );
      const test = yield* Testing.make(app, { http, print: "none" });
      const call = (id: string) =>
        mcp(test, "tools/call", { name: "paths.getItem", arguments: { path: { id } } });
      for (const id of ["..", "."]) {
        const refused = yield* call(id);
        expect(refused.result?.isError, `${id} is refused`).toBe(true);
      }
      expect(sent, "nothing outside the operation's path was sent").toEqual([]);
      for (const id of ["../admin", "a/../../admin", "%2e%2e", "//elsewhere.example.test", "?x=1"])
        yield* call(id);
      expect(sent.map((url) => new URL(url).origin)).toEqual(Array(5).fill(origin));
      expect(
        sent.every((url) => new URL(url).pathname.startsWith("/v1/items/")),
        `each value stays inside /v1/items/: ${sent.join(" ")}`,
      ).toBe(true);
    }),
);
