import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://query.example.test";
const text = { type: "string" };
const list = { type: "array", items: text };
const filter = { type: "object", properties: { status: text, owner: text } };
const document = {
  openapi: "3.1.0",
  info: { title: "Query styles", version: "1" },
  servers: [{ url: origin }],
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          { name: "tags", in: "query", style: "form", explode: false, schema: list },
          { name: "ids", in: "query", style: "form", explode: true, schema: list },
          { name: "pipes", in: "query", style: "pipeDelimited", explode: false, schema: list },
          { name: "spaces", in: "query", style: "spaceDelimited", explode: false, schema: list },
          { name: "filter", in: "query", style: "deepObject", explode: true, schema: filter },
          {
            name: "rfilter",
            in: "query",
            style: "deepObject",
            explode: true,
            allowReserved: true,
            schema: filter,
          },
          { name: "q", in: "query", schema: text },
          { name: "path", in: "query", allowReserved: true, schema: text },
        ],
        responses: {
          "200": {
            description: "Items",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
};

const app = OpenApi.tools({
  prefix: "shop",
  description: "List items.",
  source: { document },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "query-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const cases = [
  [{ tags: ["red", "blue"] }, "tags=red,blue"],
  [{ tags: ["red,blue", "green"] }, "tags=red%2Cblue,green"],
  [{ ids: ["a", "b"] }, "ids=a&ids=b"],
  [{ pipes: ["a", "b"] }, "pipes=a%7Cb"],
  [{ spaces: ["a", "b"] }, "spaces=a%20b"],
  [{ filter: { status: "open", owner: "me" } }, "filter%5Bstatus%5D=open&filter%5Bowner%5D=me"],
  [{ q: "two words" }, "q=two%20words"],
  [{ q: "a&b=c/d?e#f+g" }, "q=a%26b%3Dc%2Fd%3Fe%23f%2Bg"],
  [{ path: "a/b:c" }, "path=a/b:c"],
  [{ rfilter: { status: "a/b" } }, "rfilter%5Bstatus%5D=a/b"],
] as const;

it.effect("the app's HTTP client receives each query style exactly once, with its delimiters", () =>
  Effect.gen(function* () {
    const sent: string[] = [];
    const http = HttpClient.make((request, url) =>
      Effect.sync(() => {
        sent.push(url.href);
        return HttpClientResponse.fromWeb(request, Response.json({}));
      }),
    );
    const test = yield* Testing.make(app, { http, print: "none" });
    yield* test.listTools({ as: "ada" });
    for (const [query] of cases) {
      const answer = yield* test.callTool("shop.listItems", { query }, { as: "ada" });
      expect(answer.isError).toBe(false);
    }
    for (const path of ["x#y", "x#", "#"]) {
      const answer = yield* test.callTool("shop.listItems", { query: { path } }, { as: "ada" });
      expect(answer.isError).toBe(true);
    }
    expect(sent).toEqual(cases.map(([, query]) => `${origin}/items?${query}`));
  }),
);
