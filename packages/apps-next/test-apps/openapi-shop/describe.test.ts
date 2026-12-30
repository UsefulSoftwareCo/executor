import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.shop.example.test";

const document = {
  openapi: "3.1.0",
  info: { title: "Shop", version: "1.0.0" },
  servers: [{ url: `${origin}/v1` }],
  paths: {
    "/customers": {
      get: {
        operationId: "GetCustomers",
        summary: "List customers",
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer" } },
          { name: "account", in: "query", schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "Customers",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
    "/charges/{id}": {
      delete: {
        operationId: "DeleteCharge",
        summary: "Delete a charge",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Gone" } },
      },
    },
  },
};

const app = OpenApi.tools({
  prefix: "shop",
  description: "The shop.",
  source: { document },
  allowedOrigin: origin,
  operations: { allow: ["GetCustomers"] },
  approval: () => undefined,
  provided: { account: Effect.succeed("acct_ada") },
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

const http = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({}))),
);

interface Schema {
  readonly type?: string;
  readonly properties?: Readonly<Record<string, Schema>>;
}

interface Listed {
  readonly name: string;
  readonly inputSchema: Schema;
  readonly outputSchema?: Schema;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

const mcp = (
  test: Testing.TestApp,
  method: string,
  params: Record<string, unknown>,
  executor: boolean,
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
          ...(typeof params["name"] === "string" ? { "mcp-name": params["name"] } : {}),
          ...(executor
            ? { "x-executor-call": JSON.stringify({ kind: "internal", via: "listing" }) }
            : {}),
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
        readonly tools?: ReadonlyArray<Listed>;
        readonly tool?: Listed | null;
      };
    };
  });

it.effect(
  "Executor's own listing carries summaries, other clients get whole tools, and executor/describe answers one tool whole",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, { http, print: "none" });
      const summaries = (yield* mcp(test, "tools/list", {}, true)).result?.tools ?? [];
      expect(summaries.map((tool) => tool.name)).toEqual(["shop.GetCustomers"]);
      expect(summaries[0]?.inputSchema).toEqual({ type: "object" });
      expect(summaries[0]?._meta).toMatchObject({
        "io.executor/describe": "per-tool",
        "io.executor/approval": "per-call",
      });
      const whole = (yield* mcp(test, "tools/list", {}, false)).result?.tools ?? [];
      expect(Object.keys(whole[0]?.inputSchema.properties?.["query"]?.properties ?? {})).toEqual([
        "limit",
      ]);
      expect(whole[0]?._meta?.["io.executor/describe"]).toBeUndefined();
      const described = (yield* mcp(test, "executor/describe", { name: "shop.GetCustomers" }, true))
        .result?.tool;
      expect(described?.name).toBe("shop.GetCustomers");
      expect(
        Object.keys(described?.inputSchema.properties?.["query"]?.properties ?? {}),
        "the provided account stays out of the described schema",
      ).toEqual(["limit"]);
      expect(described?.outputSchema?.type).toBe("object");
      expect(described?._meta?.["io.executor/approval"]).toBe("per-call");
      expect(
        (yield* mcp(test, "executor/describe", { name: "shop.DeleteCharge" }, true)).result?.tool,
        "an operation not allowed is described as no tool",
      ).toBeNull();
      expect(
        (yield* mcp(test, "executor/describe", { name: "shop.Nothing" }, true)).result?.tool,
      ).toBeNull();
    }),
);
