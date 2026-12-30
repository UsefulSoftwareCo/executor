import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Fiber, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http";

const server = McpServer.layerHttpRequestScoped({
  name: "remote-scan",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});
const app = RemoteMcp.proxy({
  url: "https://remote.example.test/mcp",
  prefix: "remote",
  description: "A remote that pages its lists.",
}).pipe(Layer.provide(server));

interface Page {
  readonly items: ReadonlyArray<object>;
  readonly nextCursor?: string | undefined;
}

/** A 2026-07-28 remote whose `tools/list` and `resources/templates/list` answer `page(cursor)`. */
const paging = (page: (cursor: string | undefined) => Page, slowPages = false) =>
  HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.gen(function* () {
      if (slowPages && request.headers["mcp-method"] === "tools/list")
        yield* Effect.sleep("20 seconds");
      const method = request.headers["mcp-method"];
      const message =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : {};
      const answered = page(message.params?.cursor);
      const cursor = answered.nextCursor === undefined ? {} : { nextCursor: answered.nextCursor };
      const result =
        method === "server/discover"
          ? {
              resultType: "complete",
              ttlMs: 0,
              cacheScope: "private",
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {}, resources: {} },
              _meta: { "io.modelcontextprotocol/serverInfo": { name: "paging", version: "1.0.0" } },
            }
          : method === "tools/list"
            ? {
                resultType: "complete",
                ttlMs: 0,
                cacheScope: "private",
                tools: answered.items,
                ...cursor,
              }
            : method === "resources/templates/list"
              ? {
                  resultType: "complete",
                  ttlMs: 0,
                  cacheScope: "private",
                  resourceTemplates: answered.items,
                  ...cursor,
                }
              : { resultType: "complete", ttlMs: 0, cacheScope: "private", resources: [] };
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ jsonrpc: "2.0", id: message.id ?? null, result }),
      );
    }),
  );

/** A list request from a client that speaks an extension, so the part's own scan answers it. */
const listed = (test: Testing.TestApp, method: string) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {
                extensions: { "io.example/probe": {} },
              },
            },
          },
        }),
      }),
      { as: "u1" },
    );
    return (yield* Effect.promise(() => response.json())) as {
      readonly result?: Record<string, ReadonlyArray<unknown>>;
      readonly error?: { readonly message: string };
    };
  });

const tool = (name: string, description = "A tool") => ({
  name,
  description,
  inputSchema: { type: "object" },
});

it.effect(
  "a remote that repeats a cursor fails the part's tool listing instead of listing its pages again",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, {
        http: paging(() => ({ items: [tool("again")], nextCursor: "same" })),
        print: "none",
      });
      const answer = yield* listed(test, "tools/list");
      expect(answer.result).toBeUndefined();
      expect(answer.error?.message).toContain(
        'The remote MCP server under "remote" did not list its tools',
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "a remote whose pages never end fails the part's tool listing at the page limit, not with the pages it had",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, {
        http: paging((cursor) => {
          const page = cursor === undefined ? 0 : Number(cursor);
          return { items: [tool(`tool_${page}`)], nextCursor: String(page + 1) };
        }),
        print: "none",
      });
      const answer = yield* listed(test, "tools/list");
      expect(answer.result).toBeUndefined();
      expect(answer.error?.message).toContain(
        'The remote MCP server under "remote" did not list its tools',
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "pages each within one answer's size but together past it fail the part's tool listing",
  () =>
    Effect.gen(function* () {
      const description = "x".repeat(1024 * 1024);
      const test = yield* Testing.make(app, {
        http: paging((cursor) => {
          const page = cursor === undefined ? 0 : Number(cursor);
          return {
            items: [tool(`big_${page}`, description)],
            nextCursor: page < 39 ? String(page + 1) : undefined,
          };
        }),
        print: "none",
      });
      const answer = yield* listed(test, "tools/list");
      expect(answer.result).toBeUndefined();
      expect(answer.error?.message).toContain(
        'The remote MCP server under "remote" did not list its tools',
      );
    }).pipe(Effect.scoped),
);

it.effect("a remote that repeats a cursor fails the part's resource template listing", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, {
      http: paging(() => ({
        items: [{ uriTemplate: "memo://notes/{id}", name: "A note" }],
        nextCursor: "same",
      })),
      print: "none",
    });
    const answer = yield* listed(test, "resources/templates/list");
    expect(answer.result).toBeUndefined();
    expect(answer.error?.message).toContain(
      'The remote MCP server under "remote" did not list its resource templates',
    );
  }).pipe(Effect.scoped),
);

it.effect(
  "pages that each answer within their own deadline but together take longer than a listing fail it",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, {
        http: paging((cursor) => {
          const page = cursor === undefined ? 0 : Number(cursor);
          return {
            items: [tool(`slow_${page}`)],
            nextCursor: page < 2 ? String(page + 1) : undefined,
          };
        }, true),
        print: "none",
      });
      const listing = yield* Effect.forkChild(listed(test, "tools/list"));
      const pagesAnswered = ["first", "second", "third"];
      for (const _page of pagesAnswered) yield* test.advance("21 seconds");
      const answer = yield* Fiber.join(listing);
      expect(answer.result).toBeUndefined();
      expect(answer.error?.message).toContain(
        'The remote MCP server under "remote" did not list its tools',
      );
    }).pipe(Effect.scoped),
);
