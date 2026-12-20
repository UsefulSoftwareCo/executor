import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.relative.example.test";
const json = { "application/json": { schema: { type: "object" } } };

const document = (servers: ReadonlyArray<{ readonly url: string }>) => ({
  openapi: "3.1.0",
  info: { title: "Relative", version: "1.0.0" },
  servers,
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        summary: "List items",
        responses: { "200": { description: "Items", content: json } },
      },
    },
  },
});

const app = (url: string) =>
  OpenApi.tools({
    prefix: "relative",
    description: "An API whose document names its server relative to itself.",
    source: { url },
    allowedOrigin: origin,
  }).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "relative-tools",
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
        readonly tools?: ReadonlyArray<{ readonly name: string }>;
        readonly isError?: boolean;
      };
    };
  });

const serving = (
  routes: Record<string, () => Response>,
  sent: Array<string>,
): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    Effect.sync(() => {
      const route = routes[request.url];
      if (route !== undefined) return HttpClientResponse.fromWeb(request, route());
      sent.push(`${request.method} ${request.url}`);
      return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
    }),
  );

it.effect(
  "a document whose server is relative resolves it against the document's own address",
  () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const documentUrl = `${origin}/openapi.json`;
      const http = serving(
        { [documentUrl]: () => Response.json(document([{ url: "/v1" }])) },
        sent,
      );
      const test = yield* Testing.make(app(documentUrl), {
        http,
        print: "none",
      });
      const listed = (yield* mcp(test, "tools/list", {})).result?.tools ?? [];
      expect(listed.map((tool) => tool.name)).toEqual(["relative.listItems"]);
      yield* mcp(test, "tools/call", {
        name: "relative.listItems",
        arguments: {},
      });
      expect(sent).toEqual([`GET ${origin}/v1/items`]);
    }),
);

it.effect(
  "a document address that redirects within its origin is followed, and relative servers resolve against where the document was found",
  () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const documentUrl = `${origin}/openapi.json`;
      const http = serving(
        {
          [documentUrl]: () =>
            new Response(null, {
              status: 302,
              headers: { location: "/specs/v2/openapi.json" },
            }),
          [`${origin}/specs/v2/openapi.json`]: () => Response.json(document([{ url: "api" }])),
        },
        sent,
      );
      const test = yield* Testing.make(app(documentUrl), {
        http,
        print: "none",
      });
      const listed = (yield* mcp(test, "tools/list", {})).result?.tools ?? [];
      expect(listed.map((tool) => tool.name)).toEqual(["relative.listItems"]);
      yield* mcp(test, "tools/call", {
        name: "relative.listItems",
        arguments: {},
      });
      expect(sent).toEqual([`GET ${origin}/specs/v2/api/items`]);
    }),
);

it.effect("a document address that redirects to another origin is not followed", () =>
  Effect.gen(function* () {
    const sent: Array<string> = [];
    const documentUrl = `${origin}/openapi.json`;
    const elsewhere = "https://elsewhere.example.test/openapi.json";
    let fetchedElsewhere = false;
    const http = serving(
      {
        [documentUrl]: () =>
          new Response(null, {
            status: 302,
            headers: { location: elsewhere },
          }),
        [elsewhere]: () => {
          fetchedElsewhere = true;
          return Response.json(document([{ url: origin }]));
        },
      },
      sent,
    );
    const test = yield* Testing.make(app(documentUrl), {
      http,
      print: "none",
    });
    const listed = (yield* mcp(test, "tools/list", {})).result?.tools ?? [];
    expect(listed).toEqual([]);
    expect(fetchedElsewhere).toBe(false);
  }),
);

it.effect("a redirect loop on the document address stops after a bounded number of hops", () =>
  Effect.gen(function* () {
    const sent: Array<string> = [];
    const documentUrl = `${origin}/openapi.json`;
    let hops = 0;
    const http = serving(
      {
        [documentUrl]: () => {
          hops++;
          return new Response(null, {
            status: 302,
            headers: { location: "/openapi.json" },
          });
        },
      },
      sent,
    );
    const test = yield* Testing.make(app(documentUrl), {
      http,
      print: "none",
    });
    const listed = (yield* mcp(test, "tools/list", {})).result?.tools ?? [];
    expect(listed).toEqual([]);
    expect(hops).toBeLessThanOrEqual(4);
  }),
);

it.effect("a document address that never finishes its answer fails the listing at a deadline", () =>
  Effect.gen(function* () {
    const documentUrl = `${origin}/openapi.json`;
    const http = HttpClient.make((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          new Response(
            Stream.toReadableStream(
              Stream.concat(Stream.make(new TextEncoder().encode('{"openapi":')), Stream.never),
            ),
            { headers: { "content-type": "application/json" } },
          ),
        ),
      ),
    );
    const test = yield* Testing.make(app(documentUrl), {
      http,
      print: "none",
    });
    const listing = yield* Effect.forkChild(mcp(test, "tools/list", {}));
    yield* TestClock.adjust("10 minutes");
    const listed = yield* Fiber.join(listing);
    expect(listed.result?.tools ?? []).toEqual([]);
  }),
);
