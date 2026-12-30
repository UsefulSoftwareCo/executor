import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.web.example.test";
const documentUrl = "https://docs.web.example.test/openapi.json";
const listedCap = 256 * 1024;
const definitionCount = 60;
const operationCount = 24;

/**
 * Every definition names the next and the first, so one reference reaches all of them, about
 * 480 KB together: the shape of Stripe's and of a document whose references cycle.
 */
const webDocument = () => {
  const schemas: Record<string, unknown> = {
    Small: { type: "object", properties: { id: { type: "string" } } },
  };
  for (let index = 0; index < definitionCount; index++)
    schemas[`Node${index}`] = {
      type: "object",
      description: `Node ${index}. ${"A long description of this node. ".repeat(240)}`,
      properties: {
        id: { type: "string" },
        next: { $ref: `#/components/schemas/Node${(index + 1) % definitionCount}` },
        root: { $ref: "#/components/schemas/Node0" },
      },
    };
  const paths: Record<string, unknown> = {};
  for (let index = 0; index < operationCount; index++) {
    const large = index % 2 === 0;
    const reference = { $ref: `#/components/schemas/${large ? "Node0" : "Small"}` };
    paths[`/items${index}`] = {
      post: {
        operationId: `${large ? "web" : "small"}${index}`,
        parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }],
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { node: reference, note: { type: "string" } } },
            },
          },
        },
        responses: {
          "200": { description: "ok", content: { "application/json": { schema: reference } } },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "Web", version: "1.0.0" },
    servers: [{ url: origin }],
    paths,
    components: { schemas },
  };
};

const app = OpenApi.tools({
  prefix: "web",
  description: "An API whose schemas reach one another.",
  source: { url: documentUrl },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "web-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

interface Listed {
  readonly name: string;
  readonly inputSchema: {
    readonly $defs?: Record<string, unknown>;
    readonly properties?: Record<string, { readonly properties?: Record<string, unknown> }>;
  };
  readonly outputSchema?: { readonly $defs?: Record<string, unknown> };
  readonly _meta?: Record<string, unknown>;
}

const rpc = (test: Testing.TestApp, method: string, params: object, executor: boolean) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          ...("name" in params ? { "mcp-name": String(params.name) } : {}),
          ...(executor
            ? {
                "x-executor-call": JSON.stringify({
                  kind: "internal",
                  via: "listing",
                  readsUnavailableParts: true,
                }),
              }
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
    const text = yield* Effect.promise(() => response.text());
    return { text, json: JSON.parse(text) as { readonly result: Record<string, unknown> } };
  });

it.effect(
  "a tool whose schemas reach past 256 KB of definitions is listed and described within the cap, its summaries store no schema, and a call still validates against the whole schema",
  () =>
    Effect.gen(function* () {
      const seen: Array<string> = [];
      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.url === documentUrl)
            return HttpClientResponse.fromWeb(request, Response.json(webDocument()));
          seen.push(`${request.method} ${new URL(request.url).pathname}`);
          return HttpClientResponse.fromWeb(request, Response.json({ id: "n1" }));
        }),
      );
      const test = yield* Testing.make(app, { http, print: "none" });

      const full = yield* rpc(test, "tools/list", {}, false);
      const tools = full.json.result["tools"] as ReadonlyArray<Listed>;
      expect(tools).toHaveLength(operationCount);
      for (const tool of tools)
        expect(
          JSON.stringify(tool).length,
          `${tool.name} stays within twice the cap, input and output`,
        ).toBeLessThan(2 * listedCap);
      expect(full.text.length, "the whole listing is bounded by the cap per tool").toBeLessThan(
        operationCount * 2 * listedCap,
      );

      const web = tools.find((tool) => tool.name === "web.web0");
      const small = tools.find((tool) => tool.name === "web.small1");
      expect(web?.outputSchema, "an output schema past the cap is left out").toBeUndefined();
      expect(
        web?.inputSchema.$defs,
        "an input past the cap bundles no definitions",
      ).toBeUndefined();
      expect(web?.inputSchema.properties?.["body"]).toBeDefined();
      expect(JSON.stringify(web?.inputSchema)).toContain('"title":"Node0"');
      expect(JSON.stringify(web?.inputSchema)).not.toContain('"$ref"');
      expect(Object.keys(small?.outputSchema?.$defs ?? {}), "a small schema is whole").toEqual([
        "Small",
      ]);
      expect(Object.keys(small?.inputSchema.$defs ?? {})).toEqual(["Small"]);

      const described = yield* rpc(test, "executor/describe", { name: "web.web0" }, true);
      expect(
        described.json.result["tool"],
        "describe answers the tool as the listing does",
      ).toMatchObject({ name: "web.web0", inputSchema: web?.inputSchema });
      expect(
        (described.json.result["tool"] as Listed).outputSchema,
        "and leaves out the same output schema",
      ).toBeUndefined();

      const summaries = yield* rpc(test, "tools/list", {}, true);
      const summarised = summaries.json.result["tools"] as ReadonlyArray<Listed>;
      expect(summarised).toHaveLength(operationCount);
      expect(summaries.text.length, "Executor's listing carries summaries alone").toBeLessThan(
        operationCount * 1_000,
      );
      expect(summarised.every((tool) => tool._meta?.["io.executor/describe"] === "per-tool")).toBe(
        true,
      );

      const pages = yield* test.sql<{
        readonly id: string;
        readonly bytes: number;
      }>`SELECT id, length(value) AS bytes FROM apps_key_value WHERE id LIKE 'apps/openapi/web/%/summaries/%'`.pipe(
        Effect.orDie,
      );
      expect(pages, "the summaries fit one page").toHaveLength(1);
      expect(pages[0]?.bytes ?? Infinity, "and hold no schema").toBeLessThan(4_000);

      const called = yield* test.callTool(
        "web.web0",
        { body: { node: { id: "n1" } } },
        { as: "ada" },
      );
      expect(called.isError).toBe(false);
      const refused = yield* test.callTool(
        "web.web0",
        { body: { node: { next: { id: 7 } } } },
        { as: "ada" },
      );
      expect(refused.isError, "a value the whole schema refuses is refused").toBe(true);
      expect(refused.text).toContain("does not fit");
      expect(seen).toEqual(["POST /items0"]);
    }),
);
