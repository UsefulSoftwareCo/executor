import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.shop.example.test";
const documentUrl = "https://docs.shop.example.test/openapi.json";

const customers = {
  get: {
    operationId: "GetCustomers",
    summary: "List customers",
    responses: {
      "200": {
        description: "Customers",
        content: {
          "application/json": {
            schema: { type: "object", properties: { data: { type: "array" } } },
          },
        },
      },
    },
  },
};
const refunds = {
  post: {
    operationId: "PostRefunds",
    summary: "Refund a charge",
    responses: { "200": { description: "The refund" } },
  },
};
const tags = {
  get: {
    operationId: "GetTags",
    summary: "List tags",
    responses: {
      "200": {
        description: "Tags",
        content: { "application/json": { schema: { type: "array", items: { type: "string" } } } },
      },
    },
  },
};
const events = {
  get: {
    operationId: "StreamEvents",
    summary: "Follow events",
    responses: {
      "200": { description: "Events", content: { "text/event-stream": { schema: {} } } },
    },
  },
};

const documentWith = (paths: Record<string, unknown>) => ({
  openapi: "3.1.0",
  info: { title: "Shop", version: "1.0.0" },
  servers: [{ url: `${origin}/v1` }],
  paths,
});

const app = OpenApi.tools({
  prefix: "shop",
  description: "The shop.",
  source: { url: documentUrl },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "shop-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const standIn = (paths: Record<string, unknown>) => {
  const seen = { documents: 0, document: documentWith(paths), calls: [] as Array<string> };
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      if (request.url === documentUrl) {
        seen.documents++;
        yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 30)));
        return HttpClientResponse.fromWeb(request, Response.json(seen.document));
      }
      const path = new URL(request.url).pathname;
      seen.calls.push(`${request.method} ${path}`);
      return HttpClientResponse.fromWeb(
        request,
        path === "/v1/refunds"
          ? new Response("gone", { status: 404 })
          : Response.json({ data: [] }),
      );
    }),
  );
  return { seen, http };
};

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
          readonly outputSchema?: { readonly type?: string };
        }>;
        readonly isError?: boolean;
        readonly structuredContent?: Record<string, unknown>;
        readonly content?: ReadonlyArray<{ readonly text?: string }>;
      };
      readonly error?: { readonly message: string };
    };
  });

it.effect("concurrent cold listings share one fetch and compile of the document", () =>
  Effect.gen(function* () {
    const { seen, http } = standIn({ "/customers": customers });
    const test = yield* Testing.make(app, { http, print: "none" });
    const answers = yield* Effect.all(
      Array.from({ length: 4 }, () => mcp(test, "tools/list", {})),
      { concurrency: "unbounded" },
    );
    for (const answer of answers)
      expect(answer.result?.tools?.map((tool) => tool.name)).toEqual(["shop.GetCustomers"]);
    expect(seen.documents).toBe(1);
  }),
);

it.effect(
  "a 404 re-checks the document at most every 30 seconds, and an operation gone from it answers as unknown",
  () =>
    Effect.gen(function* () {
      const { seen, http } = standIn({ "/customers": customers, "/refunds": refunds });
      const test = yield* Testing.make(app, { http, print: "none" });
      yield* mcp(test, "tools/list", {});
      expect(seen.documents).toBe(1);
      const first = yield* mcp(test, "tools/call", { name: "shop.PostRefunds", arguments: {} });
      expect(first.result?.isError).toBe(true);
      expect(first.result?.structuredContent).toMatchObject({ status: 404 });
      expect(seen.documents, "the 404 re-checked the document").toBe(2);
      yield* mcp(test, "tools/call", { name: "shop.PostRefunds", arguments: {} });
      expect(seen.documents, "not again within 30 seconds").toBe(2);
      seen.document = documentWith({ "/customers": customers });
      yield* test.advance("31 seconds");
      const gone = yield* mcp(test, "tools/call", { name: "shop.PostRefunds", arguments: {} });
      expect(seen.documents).toBe(3);
      expect(gone.result?.isError === true ? "error result" : gone.error?.message).toContain(
        "shop.PostRefunds",
      );
      expect(seen.calls.filter((call) => call === "POST /v1/refunds")).toHaveLength(3);
    }),
);

it.effect(
  "an operation the compiler left out is not listed, and a call to it by name says why",
  () =>
    Effect.gen(function* () {
      const { http } = standIn({ "/customers": customers, "/events": events });
      const test = yield* Testing.make(app, { http, print: "none" });
      const listed = yield* mcp(test, "tools/list", {});
      expect(listed.result?.tools?.map((tool) => tool.name)).toEqual(["shop.GetCustomers"]);
      const called = yield* mcp(test, "tools/call", { name: "shop.StreamEvents", arguments: {} });
      expect(called.result?.isError).toBe(true);
      expect(called.result?.structuredContent).toMatchObject({
        kind: "left_out",
        code: "event_stream",
        method: "GET",
        path: "/events",
      });
      expect(called.result?.content?.[0]?.text).toContain("is in the document but was left out");
    }),
);

it.effect(
  "a tool whose response is an object publishes its outputSchema; an array's does not",
  () =>
    Effect.gen(function* () {
      const { http } = standIn({ "/customers": customers, "/tags": tags });
      const test = yield* Testing.make(app, { http, print: "none" });
      const listed = yield* mcp(test, "tools/list", {});
      const byName = Object.fromEntries(
        (listed.result?.tools ?? []).map((tool) => [tool.name, tool.outputSchema]),
      );
      expect(byName["shop.GetCustomers"]?.type).toBe("object");
      expect(byName["shop.GetTags"]).toBeUndefined();
      const called = yield* mcp(test, "tools/call", { name: "shop.GetCustomers", arguments: {} });
      expect(called.result?.structuredContent).toEqual({ data: [] });
    }),
);
