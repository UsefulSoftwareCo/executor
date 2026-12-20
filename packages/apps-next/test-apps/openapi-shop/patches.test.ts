import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
        responses: { "200": { description: "Customers" } },
      },
    },
  },
};

const served = (options: Partial<OpenApi.Options>) =>
  OpenApi.tools({
    prefix: "shop",
    description: "The shop.",
    source: { document },
    allowedOrigin: origin,
    ...options,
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
    const answer = (yield* Effect.promise(() => response.json())) as {
      readonly result?: {
        readonly tools: ReadonlyArray<{ readonly name: string; readonly description?: string }>;
      };
      readonly error?: { readonly message: string };
    };
    const unavailable = answer.result?.tools.find((tool) => tool.name.endsWith(".unavailable"));
    return answer.result === undefined
      ? { error: answer.error?.message ?? "" }
      : unavailable !== undefined
        ? { error: unavailable.description ?? "" }
        : { names: answer.result.tools.map((tool) => tool.name) };
  });

const seen: Array<string> = [];
const http = HttpClient.make((request) =>
  Effect.sync(() => {
    seen.push(`${request.method} ${new URL(request.url).pathname}`);
    return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
  }),
);

it.effect("patches rename an operation, and changed options recompile what is stored", () =>
  Effect.gen(function* () {
    const database = join(mkdtempSync(join(tmpdir(), "openapi-patches-")), "app.sqlite");
    const plain = yield* Testing.make(served({}), { http, database, print: "none" });
    expect(yield* listed(plain)).toEqual({ names: ["shop.GetCustomers"] });
    const patched = yield* Testing.make(
      served({
        patches: [
          { op: "replace", path: "/paths/~1customers/get/operationId", value: "ListCustomers" },
        ],
        pathPrefix: "/beta",
      }),
      { http, database, print: "none" },
    );
    expect(yield* listed(patched)).toEqual({ names: ["shop.ListCustomers"] });
    const called = yield* patched.callTool("shop.ListCustomers", {}, { as: "ada" });
    expect(called.isError).toBe(false);
    expect(seen).toEqual(["GET /v1/beta/customers"]);
    const refused = yield* Testing.make(
      served({ patches: [{ op: "remove", path: "/paths/~1orders" }] }),
      { http, database, print: "none" },
    );
    expect((yield* listed(refused)).error).toContain(
      "the patch remove /paths/~1orders does not apply to the document",
    );
  }),
);
