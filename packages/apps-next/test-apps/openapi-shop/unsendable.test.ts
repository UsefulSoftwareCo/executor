import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.unsendable.example.test";
const json = { "application/json": { schema: { type: "object" } } };
const ok = { "200": { description: "OK", content: json } };
const pathParameter = (name: string) => ({
  name,
  in: "path",
  required: true,
  schema: { type: "string" },
});
const body = (required: boolean) => ({
  required,
  content: {
    "application/json": { schema: { type: "object", properties: { q: { type: "string" } } } },
  },
});

/** Each operation a request can never fill or send, by tool name, with its code and reason. */
const unsendable = {
  "reports.getReport": {
    path: "/reports/{report_slug}",
    code: "operation_path",
    reason:
      "The path uses {report_slug}, but the operation declares no path parameter named report_slug. Declared path parameters the path does not use: report_id.",
  },
  "users.getUser": {
    path: "/users/{id?}",
    code: "operation_path",
    reason: "The path has an unclosed or stray brace, so no request can fill it.",
  },
  "users.listOpen": {
    path: "/users/{id",
    code: "operation_path",
    reason: "The path has an unclosed or stray brace, so no request can fill it.",
  },
  "jobs.getJob": {
    path: "/jobs/:jobId",
    code: "operation_path",
    reason:
      "The path writes jobId in a form a request never fills (:name, *name or a pattern such as (\\d+)). Write {name}.",
  },
  "jobs.getNumber": {
    path: "/jobs/:jobId([0-9]+)",
    code: "operation_path",
    reason:
      "The path writes jobId in a form a request never fills (:name, *name or a pattern such as (\\d+)). Write {name}.",
  },
  "jobs.getJson": {
    path: "/jobs/:jobId.json",
    code: "operation_path",
    reason:
      "The path writes jobId in a form a request never fills (:name, *name or a pattern such as (\\d+)). Write {name}.",
  },
  "files.getFile": {
    path: "/files/*filePath",
    code: "operation_path",
    reason:
      "The path writes filePath in a form a request never fills (:name, *name or a pattern such as (\\d+)). Write {name}.",
  },
  "orders.getOrder": {
    path: "/orders/(\\d+)",
    code: "operation_path",
    reason:
      "The path writes orderId in a form a request never fills (:name, *name or a pattern such as (\\d+)). Write {name}.",
  },
} as const;

const document = {
  openapi: "3.1.0",
  info: { title: "Unsendable", version: "1.0.0" },
  servers: [{ url: `${origin}/v1` }],
  paths: {
    "/reports/{report_slug}": {
      get: {
        operationId: "reports.getReport",
        parameters: [pathParameter("report_id")],
        responses: ok,
      },
    },
    "/users/{id?}": {
      get: { operationId: "users.getUser", parameters: [pathParameter("id")], responses: ok },
    },
    "/users/{id": {
      get: { operationId: "users.listOpen", parameters: [pathParameter("id")], responses: ok },
    },
    "/jobs/:jobId": {
      get: { operationId: "jobs.getJob", parameters: [pathParameter("jobId")], responses: ok },
    },
    "/jobs/:jobId([0-9]+)": {
      get: { operationId: "jobs.getNumber", parameters: [pathParameter("jobId")], responses: ok },
    },
    "/jobs/:jobId.json": {
      get: { operationId: "jobs.getJson", parameters: [pathParameter("jobId")], responses: ok },
    },
    "/files/*filePath": {
      get: { operationId: "files.getFile", parameters: [pathParameter("filePath")], responses: ok },
    },
    "/orders/(\\d+)": {
      get: {
        operationId: "orders.getOrder",
        parameters: [pathParameter("orderId")],
        responses: ok,
      },
    },
    "/search/required": {
      head: { operationId: "search.probeRequired", requestBody: body(true), responses: ok },
      get: { operationId: "search.searchRequired", requestBody: body(true), responses: ok },
    },
    "/search/optional": {
      get: {
        operationId: "search.searchOptional",
        summary: "Search with an optional body",
        requestBody: body(false),
        responses: ok,
      },
      head: {
        operationId: "search.probeOptional",
        summary: "Probe with an optional body",
        requestBody: body(false),
        responses: { "200": { description: "OK" } },
      },
      post: {
        operationId: "search.searchPost",
        summary: "Search with a required body",
        requestBody: body(true),
        responses: ok,
      },
    },
    "/items/{id}": {
      parameters: [pathParameter("id")],
      get: {
        operationId: "items.getItem",
        summary: "Read an item",
        parameters: [pathParameter("extra")],
        responses: ok,
      },
      delete: {
        operationId: "items.deleteItem",
        summary: "Delete an item",
        responses: ok,
      },
    },
    "/query?kind=a:b&limit={limit}#ignored": {
      get: {
        operationId: "query.find",
        summary: "Find with a limit",
        parameters: [
          pathParameter("limit"),
          { name: "q", in: "query", schema: { type: "string" } },
        ],
        responses: ok,
      },
    },
    "/anchored#{section}": {
      get: {
        operationId: "anchored.read",
        summary: "Read an anchored page",
        parameters: [pathParameter("section")],
        responses: ok,
      },
    },
    "/files/{id}:copy": {
      post: {
        operationId: "files.copyFile",
        summary: "Copy a file",
        parameters: [pathParameter("id")],
        responses: ok,
      },
    },
    "/items(archived)/{id}": {
      get: {
        operationId: "items.getArchived",
        summary: "Read an archived item",
        parameters: [pathParameter("id")],
        responses: ok,
      },
    },
  },
};

const app = OpenApi.tools({
  prefix: "api",
  description: "Operations a request can and cannot send.",
  source: { document },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "unsendable-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const caller = { as: "ada" };
const listing = Effect.gen(function* () {
  const sent: Array<{ method: string; url: string; body: string }> = [];
  const http = HttpClient.make((request, url) =>
    Effect.sync(() => {
      sent.push({
        method: request.method,
        url: url.href,
        body:
          request.body._tag === "Uint8Array"
            ? new TextDecoder().decode(request.body.body)
            : request.body._tag,
      });
      return HttpClientResponse.fromWeb(
        request,
        request.method === "HEAD" ? new Response(null) : Response.json({ ok: true }),
      );
    }),
  );
  const test = yield* Testing.make(app, { http, print: "none" });
  const tools = yield* test.listTools(caller);
  const tool = (name: string) => tools.find((entry) => entry.name === `api.${name}`);
  const call = (name: string, args: unknown) => test.callTool(`api.${name}`, args, caller);
  return { sent, tools, tool, call };
});

it.effect(
  "unsendable operations are omitted and calls by name explain why without sending a request",
  () =>
    Effect.gen(function* () {
      const { sent, tools, call } = yield* listing;
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "api.anchored.read",
        "api.files.copyFile",
        "api.items.deleteItem",
        "api.items.getArchived",
        "api.items.getItem",
        "api.query.find",
        "api.search.probeOptional",
        "api.search.probeRequired",
        "api.search.searchOptional",
        "api.search.searchPost",
        "api.search.searchRequired",
      ]);
      for (const [name, { path, code, reason }] of Object.entries(unsendable)) {
        const called = yield* call(name, {});
        expect(called.isError, name).toBe(true);
        expect(called.structured, name).toEqual({
          kind: "left_out",
          code,
          method: "GET",
          path,
        });
        expect(called.text, name).toContain(reason);
      }
      expect(sent).toEqual([]);
    }),
);

it.effect(
  "GET and HEAD omit optional bodies from the schema and request while POST keeps its required body",
  () =>
    Effect.gen(function* () {
      const { sent, tool, call } = yield* listing;
      for (const name of ["search.searchOptional", "search.probeOptional"]) {
        const schema = tool(name)?.inputSchema;
        expect(schema, name).toHaveProperty("properties", {});
        expect(tool(name)?.description, name).toContain(
          "GET and HEAD requests omit the optional request body.",
        );
        expect((yield* call(name, {})).isError, name).toBe(false);
      }
      for (const name of ["search.searchRequired", "search.probeRequired"]) {
        expect(tool(name)?.inputSchema, name).toHaveProperty("properties", {});
        expect(tool(name)?.description, name).toContain("so it is sent without one.");
        expect((yield* call(name, {})).isError, name).toBe(false);
      }
      expect(tool("search.searchPost")?.inputSchema).toMatchObject({
        properties: { body: {}, contentType: { type: "string" } },
        required: ["body"],
      });
      expect(tool("search.searchPost")?.description).toBe("Search with a required body");
      expect((yield* call("search.searchPost", { body: { q: "shoes" } })).isError).toBe(false);
      expect(sent).toEqual([
        { method: "GET", url: `${origin}/v1/search/optional`, body: "Empty" },
        { method: "HEAD", url: `${origin}/v1/search/optional`, body: "Empty" },
        { method: "GET", url: `${origin}/v1/search/required`, body: "Empty" },
        { method: "HEAD", url: `${origin}/v1/search/required`, body: "Empty" },
        { method: "POST", url: `${origin}/v1/search/optional`, body: '{"q":"shoes"}' },
      ]);
    }),
);

it.effect(
  "unused path values are disclosed and fixed queries, colons and literal parentheses still work",
  () =>
    Effect.gen(function* () {
      const { sent, tool, call } = yield* listing;
      expect(tool("items.getItem")?.description).toBe(
        "Read an item\nIts path does not hold extra, so any value given is not sent.",
      );
      expect(tool("items.getItem")?.inputSchema).toMatchObject({
        required: ["path"],
        properties: { path: { required: ["id", "extra"] } },
      });
      expect(tool("anchored.read")?.description).toBe(
        "Read an anchored page\nIts path does not hold section, so any value given is not sent.",
      );
      for (const name of ["items.deleteItem", "query.find", "files.copyFile", "items.getArchived"])
        expect(tool(name)?.description, name).not.toContain("\n");
      const calls = [
        ["items.getItem", { path: { id: "7", extra: "x" } }],
        ["items.deleteItem", { path: { id: "7" } }],
        ["query.find", { path: { limit: "5" } }],
        ["query.find", { path: { limit: "x&#" }, query: { q: "two words" } }],
        ["anchored.read", { path: { section: "intro" } }],
        ["files.copyFile", { path: { id: "a1" } }],
        ["items.getArchived", { path: { id: "9" } }],
      ] as const;
      for (const [name, args] of calls) expect((yield* call(name, args)).isError, name).toBe(false);
      expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
        `GET ${origin}/v1/items/7`,
        `DELETE ${origin}/v1/items/7`,
        `GET ${origin}/v1/query?kind=a:b&limit=5`,
        `GET ${origin}/v1/query?kind=a:b&limit=x%26%23&q=two%20words`,
        `GET ${origin}/v1/anchored`,
        `POST ${origin}/v1/files/a1:copy`,
        `GET ${origin}/v1/items(archived)/9`,
      ]);
    }),
);
