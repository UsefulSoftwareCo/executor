import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.shop.example.test";

const json = { "application/json": { schema: { type: "object" } } };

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
          { name: "limit", in: "query", required: true, schema: { type: "integer" } },
          { name: "q", in: "query", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Customers", content: json } },
      },
    },
    "/refunds": {
      post: {
        operationId: "PostRefunds",
        summary: "Refund a charge",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["charge", "account"],
                properties: { charge: { type: "string" }, account: { type: "string" } },
              },
            },
          },
        },
        responses: { "200": { description: "The refund", content: json } },
      },
    },
    "/charges/{id}": {
      delete: {
        operationId: "DeleteCharge",
        summary: "Delete a charge",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Gone", content: json } },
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

const standIn = () => {
  const seen: Array<{ readonly url: string; readonly body: string }> = [];
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const web = new Request(request.url, {
        method: request.method,
        ...(request.body._tag === "Uint8Array"
          ? { body: request.body.body as Uint8Array<ArrayBuffer> }
          : {}),
      });
      const body = yield* Effect.promise(() => web.text());
      const url = new URL(request.url);
      seen.push({ url: `${request.method} ${url.pathname}${url.search}`, body });
      return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
    }),
  );
  return { seen, http };
};

interface Shape {
  readonly properties?: Readonly<Record<string, Shape>>;
  readonly required?: ReadonlyArray<string>;
  readonly anyOf?: ReadonlyArray<Shape>;
}

const mcp = (
  test: Testing.TestApp,
  method: string,
  params: Record<string, unknown>,
  executor = true,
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
          ...(executor
            ? {
                "x-executor-call": JSON.stringify({
                  kind: "internal",
                  via: "listing",
                  readsUnavailableParts: true,
                }),
              }
            : {}),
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
          readonly inputSchema: Shape;
          readonly _meta?: Record<string, unknown>;
        }>;
        readonly isError?: boolean;
      };
      readonly error?: { readonly message: string; readonly data?: unknown };
    };
  });

it.effect("operations: a tool not allowed is neither listed nor callable, by operationId", () =>
  Effect.gen(function* () {
    const { seen, http } = standIn();
    const test = yield* Testing.make(
      served({ operations: { allow: ["GetCustomers", "PostRefunds"] } }),
      {
        http,
        print: "none",
      },
    );
    const listed = yield* mcp(test, "tools/list", {});
    expect(listed.result?.tools?.map((tool) => tool.name).sort()).toEqual([
      "shop.GetCustomers",
      "shop.PostRefunds",
    ]);
    const refused = yield* mcp(test, "tools/call", {
      name: "shop.DeleteCharge",
      arguments: { path: { id: "ch_1" } },
    });
    expect(refused.result?.isError === true || refused.error !== undefined).toBe(true);
    expect(seen).toEqual([]);
    const blocked = yield* Testing.make(served({ operations: { block: ["DeleteCharge"] } }), {
      http,
      print: "none",
    });
    const rest = yield* mcp(blocked, "tools/list", {});
    expect(rest.result?.tools?.map((tool) => tool.name).sort()).toEqual([
      "shop.GetCustomers",
      "shop.PostRefunds",
    ]);
  }),
);

it.effect("approval: every listed tool is marked per-call for Executor", () =>
  Effect.gen(function* () {
    const { http } = standIn();
    const test = yield* Testing.make(
      served({ approval: ({ tool }) => (tool === "GetCustomers" ? "ask" : undefined) }),
      { http, print: "none" },
    );
    const listed = yield* mcp(test, "tools/list", {});
    expect(listed.result?.tools?.map((tool) => tool._meta?.["io.executor/approval"])).toEqual([
      "per-call",
      "per-call",
      "per-call",
    ]);
  }),
);

it.effect(
  "provided: a query parameter and a body property leave the schema and are filled as the caller",
  () =>
    Effect.gen(function* () {
      const { seen, http } = standIn();
      const test = yield* Testing.make(
        served({ provided: { limit: Effect.succeed(5), account: Effect.succeed("acct_ada") } }),
        { http, print: "none" },
      );
      const listed = yield* mcp(test, "tools/list", {}, false);
      const customers = listed.result?.tools?.find((tool) => tool.name === "shop.GetCustomers");
      expect(Object.keys(customers?.inputSchema.properties?.["query"]?.properties ?? {})).toEqual([
        "q",
      ]);
      expect(customers?.inputSchema.required ?? []).not.toContain("query");
      const refunds = listed.result?.tools?.find((tool) => tool.name === "shop.PostRefunds");
      const body = refunds?.inputSchema.anyOf?.[0]?.properties?.["body"];
      expect(Object.keys(body?.properties ?? {})).toEqual(["charge"]);
      expect(body?.required).toEqual(["charge"]);
      const read = yield* test.callTool(
        "shop.GetCustomers",
        { query: { limit: 99, q: "ada" } },
        { as: "ada" },
      );
      expect(read.isError).toBe(false);
      const wrote = yield* test.callTool(
        "shop.PostRefunds",
        { body: { charge: "ch_1", account: "someone_else" } },
        { as: "ada" },
      );
      expect(wrote.isError).toBe(false);
      expect(seen.map((entry) => entry.url)).toEqual([
        "GET /v1/customers?limit=5&q=ada",
        "POST /v1/refunds",
      ]);
      expect(JSON.parse(seen[1]?.body ?? "{}")).toEqual({ charge: "ch_1", account: "acct_ada" });
    }),
);

it.effect(
  "provided: an approval function never sees a value the app provides in place of the caller's",
  () =>
    Effect.gen(function* () {
      const { seen, http } = standIn();
      const seenInputs: Array<unknown> = [];
      const test = yield* Testing.make(
        served({
          provided: { limit: Effect.succeed(5), account: Effect.succeed("acct_ada") },
          approval: ({ tool, input }) => {
            seenInputs.push(input);
            return tool === "PostRefunds" &&
              typeof input === "object" &&
              input !== null &&
              "body" in input &&
              typeof input.body === "object" &&
              input.body !== null &&
              "account" in input.body
              ? "allow"
              : undefined;
          },
        }),
        { http, print: "none" },
      );
      const answer = yield* mcp(test, "executor/approval", {
        name: "shop.PostRefunds",
        arguments: { body: { charge: "ch_1", account: "someone_else" } },
      });
      expect(
        (answer as { readonly result?: { readonly approval?: unknown } }).result?.approval,
      ).toBeNull();
      expect(seenInputs).toEqual([{ body: { charge: "ch_1" } }]);
      const read = yield* mcp(test, "executor/approval", {
        name: "shop.GetCustomers",
        arguments: { query: { limit: 99, q: "ada" } },
      });
      expect(
        (read as { readonly result?: { readonly approval?: unknown } }).result?.approval,
      ).toBeNull();
      expect(seenInputs[1]).toEqual({ query: { q: "ada" } });
      expect(seen).toEqual([]);
    }),
);

it.effect("provided: a name no operation takes fails the listing, naming it", () =>
  Effect.gen(function* () {
    const { http } = standIn();
    const test = yield* Testing.make(served({ provided: { ghost: Effect.succeed(1) } }), {
      http,
      print: "none",
    });
    const listed = yield* mcp(test, "tools/list", {});
    expect(JSON.stringify(listed.error ?? listed)).toContain(
      'no operation takes the provided \\"ghost\\"',
    );
  }),
);

it.effect(
  "approval: executor/approval answers the part's function for the operation, never calling the API",
  () =>
    Effect.gen(function* () {
      const { seen, http } = standIn();
      const test = yield* Testing.make(
        served({
          approval: ({ tool }) => {
            if (tool === "DeleteCharge") throw new Error("no rule for deletes");
            return tool === "GetCustomers" ? "ask" : tool === "PostRefunds" ? "allow" : undefined;
          },
        }),
        { http, print: "none" },
      );
      const asked = (name: string) =>
        Effect.map(
          mcp(test, "executor/approval", { name, arguments: {} }),
          (answer) =>
            (answer as { readonly result?: { readonly approval?: unknown } }).result?.approval,
        );
      expect(yield* asked("shop.GetCustomers")).toBe("ask");
      expect(yield* asked("shop.PostRefunds")).toBe("allow");
      expect(yield* asked("shop.DeleteCharge")).toBe("ask");
      expect(seen).toEqual([]);
      const plain = yield* Testing.make(served({}), { http, print: "none" });
      const unruled = yield* mcp(plain, "executor/approval", {
        name: "shop.GetCustomers",
        arguments: {},
      });
      expect(
        (unruled as { readonly result?: { readonly approval?: unknown } }).result?.approval,
      ).toBeNull();
    }),
);
