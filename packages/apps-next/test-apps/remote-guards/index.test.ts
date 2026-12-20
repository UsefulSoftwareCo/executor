import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Exit, Fiber, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const echo = {
  name: "echo",
  description: "Echo the text back",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
};

const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : {};

const json = (
  request: HttpClientRequest.HttpClientRequest,
  message: object,
  headers: Record<string, string> = {},
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify({ jsonrpc: "2.0", ...message }), {
      headers: { "content-type": "application/json", ...headers },
    }),
  );

const discovered = {
  resultType: "complete",
  ttlMs: 0,
  cacheScope: "private",
  supportedVersions: ["2026-07-28"],
  capabilities: { tools: {} },
  _meta: { "io.modelcontextprotocol/serverInfo": { name: "remote", version: "1.0.0" } },
};

const server = McpServer.layerHttpRequestScoped({
  name: "remote-guards",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});
const app = RemoteMcp.proxy({
  url: "https://remote.example.test/mcp",
  prefix: "remote",
  description: "A remote.",
}).pipe(Layer.provide(server));

/** A tools/list from a client that speaks an extension, so the part's own exchange answers it. */
const listedWithExtension = (test: Testing.TestApp) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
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
      readonly result?: { readonly tools: ReadonlyArray<{ readonly name: string }> };
      readonly error?: { readonly message: string };
    };
  });

it.effect(
  "a cold listing for a client that speaks an extension, whose remote never finishes its discovery answer, fails at the handshake's deadline",
  () =>
    Effect.gen(function* () {
      const stalled = HttpClient.make((request) =>
        Effect.sync(() =>
          request.headers["mcp-method"] === "server/discover"
            ? HttpClientResponse.fromWeb(
                request,
                new Response(new ReadableStream({ start: () => {} }), {
                  headers: { "content-type": "application/json" },
                }),
              )
            : json(request, {
                id: bodyOf(request).id,
                result: { resultType: "complete", ttlMs: 0, cacheScope: "private", tools: [echo] },
              }),
        ),
      );
      const test = yield* Testing.make(app, { http: stalled, print: "none" });
      const listing = yield* Effect.forkChild(listedWithExtension(test));
      yield* test.advance("31 seconds");
      const listed = yield* Fiber.join(listing);
      expect(listed.error?.message).toContain(
        'The remote MCP server under "remote" did not list its tools',
      );
    }).pipe(Effect.scoped),
);

/** A remote that speaks only 2025-11-25; `closing` answers the session's DELETE. */
const older = (
  closing: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse>,
  type = "application/json",
) =>
  HttpClient.make((request) =>
    Effect.gen(function* () {
      if (request.method === "DELETE") return yield* closing(request);
      if (request.method !== "POST")
        return HttpClientResponse.fromWeb(request, new Response("No stream", { status: 405 }));
      const message = bodyOf(request);
      if (message.id === undefined)
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }));
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "older", version: "1.0.0" },
            }
          : message.method === "tools/list"
            ? { tools: [echo] }
            : message.method === "tools/call"
              ? { content: [{ type: "text", text: message.params.arguments.text }] }
              : undefined;
      return result === undefined
        ? json(request, { id: message.id, error: { code: -32601, message: "Method not found" } })
        : HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }), {
              headers: { "content-type": type, "mcp-session-id": "s1" },
            }),
          );
    }),
  );

it.effect(
  "a 2025-11-25 remote that answers a call and then never answers the session's DELETE still has its answer returned, within the cleanup's bound",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, { http: older(() => Effect.never), print: "none" });
      const listing = yield* Effect.forkChild(listedWithExtension(test));
      const unansweredDeletes = ["the handshake's session", "the exchange's session"];
      for (const _session of unansweredDeletes) yield* test.advance("11 seconds");
      const listed = yield* Fiber.join(listing);
      expect(listed.result?.tools.map((tool) => tool.name)).toEqual(["remote.echo"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a 2025-11-25 remote that ends its session with an empty 204 labelled as JSON lists its tools",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, {
        http: older((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(null, { status: 204, headers: { "content-type": "application/json" } }),
            ),
          ),
        ),
        print: "none",
      });
      expect((yield* test.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual([
        "remote.echo",
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a listing whose media type is written Application/JSON is held to the depth bound before Effect's client reads it",
  () =>
    Effect.gen(function* () {
      const levels = 10_000;
      const deep =
        '{"type":"object","properties":{"a":'.repeat(levels) +
        '{"type":"string"}' +
        "}}".repeat(levels);
      const newer = HttpClient.make((request) =>
        Effect.sync(() => {
          const method = request.headers["mcp-method"];
          const id = JSON.stringify(bodyOf(request).id ?? null);
          const result =
            method === "server/discover"
              ? JSON.stringify(discovered)
              : `{"resultType":"complete","ttlMs":0,"cacheScope":"private","tools":[{"name":"deep","inputSchema":${deep}}]}`;
          return HttpClientResponse.fromWeb(
            request,
            new Response(`{"jsonrpc":"2.0","id":${id},"result":${result}}`, {
              headers: { "content-type": "Application/JSON" },
            }),
          );
        }),
      );
      const test = yield* Testing.make(app, { http: newer, print: "none" });
      const listed = yield* Effect.exit(test.listTools({ as: "u1" }));
      expect(Exit.isFailure(listed)).toBe(true);
      expect(
        (yield* test.logs).filter((line) => line.message.includes("failed with a defect")),
      ).toEqual([]);
    }).pipe(Effect.scoped),
);
