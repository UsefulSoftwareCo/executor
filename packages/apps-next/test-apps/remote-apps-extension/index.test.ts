import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const MCP_APPS = "io.modelcontextprotocol/ui";
const mcpApps = { [MCP_APPS]: { mimeTypes: ["text/html;profile=mcp-app"] } };

const echo = {
  name: "echo",
  description: "Echo the text back",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
};
const showBoard = {
  name: "show_board",
  description: "Show the board",
  inputSchema: { type: "object" },
  _meta: { ui: { resourceUri: "ui://board/board.html" } },
};
const longJob = {
  name: "long_job",
  description: "Runs only as a task",
  inputSchema: { type: "object" },
  execution: { taskSupport: "required" },
};
const maybeTask = {
  name: "maybe_task",
  description: "Runs as a task or as a plain call",
  inputSchema: { type: "object" },
  execution: { taskSupport: "optional" },
};

const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : {};

const json = (request: HttpClientRequest.HttpClientRequest, message: object) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify({ jsonrpc: "2.0", ...message }), {
      headers: { "content-type": "application/json" },
    }),
  );

/**
 * A 2026-07-28 MCP Apps server: it lists its UI tool only to a client that declares the MCP Apps
 * extension, as the specification asks, and lists a tool that must run as a task. `seen` keeps
 * the extensions each tools/list declared.
 */
const remote = (seen: Array<unknown>) =>
  HttpClient.make((request) =>
    Effect.sync(() => {
      const message = bodyOf(request);
      const extensions =
        message.params?._meta?.["io.modelcontextprotocol/clientCapabilities"]?.extensions;
      switch (request.headers["mcp-method"]) {
        case "server/discover":
          return json(request, {
            id: message.id,
            result: {
              resultType: "complete",
              ttlMs: 0,
              cacheScope: "private",
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {} },
              instructions: "Open the board before moving a card.",
              _meta: { "io.modelcontextprotocol/serverInfo": { name: "board", version: "1.0.0" } },
            },
          });
        case "tools/list":
          seen.push(extensions ?? null);
          return json(request, {
            id: message.id,
            result: {
              resultType: "complete",
              ttlMs: 0,
              cacheScope: "private",
              tools: [
                echo,
                ...(extensions?.[MCP_APPS] === undefined ? [] : [showBoard]),
                longJob,
                maybeTask,
              ],
            },
          });
        default:
          return json(request, {
            id: message.id,
            error: { code: -32601, message: "Method not found" },
          });
      }
    }),
  );

const server = McpServer.layerHttpRequestScoped({
  name: "remote-apps-extension",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});
const app = RemoteMcp.proxy({
  url: "https://board.example.test/mcp",
  prefix: "board",
  description: "A board.",
}).pipe(Layer.provide(server));

/** One JSON-RPC request to the app's MCP server as `u1`, declaring `extensions`. */
const asked = (
  test: Testing.TestApp,
  method: string,
  extensions: Readonly<Record<string, unknown>>,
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
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": { extensions },
            },
          },
        }),
      }),
      { as: "u1" },
    );
    return (yield* Effect.promise(() => response.json())) as {
      readonly result?: {
        readonly tools?: ReadonlyArray<{ readonly name: string }>;
        readonly instructions?: string;
      };
      readonly error?: { readonly message: string };
    };
  });

it.effect(
  "a caller that declares MCP Apps is declared to the remote server too, which then lists its UI tool",
  () =>
    Effect.gen(function* () {
      const seen: Array<unknown> = [];
      const test = yield* Testing.make(app, { http: remote(seen), print: "none" });
      const listed = yield* asked(test, "tools/list", mcpApps);
      expect(listed.result?.tools?.map((tool) => tool.name)).toEqual([
        "board.echo",
        "board.show_board",
        "board.maybe_task",
      ]);
      expect(seen).toEqual([mcpApps]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a tool that must run as a task is left out of the listing whether or not the caller declares an extension",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, { http: remote([]), print: "none" });
      const plain = (yield* test.listTools({ as: "u1" })).map((tool) => tool.name);
      const declared = (yield* asked(test, "tools/list", mcpApps)).result?.tools?.map(
        (tool) => tool.name,
      );
      expect(plain).toEqual(["board.echo", "board.maybe_task"]);
      expect(declared).toEqual(["board.echo", "board.show_board", "board.maybe_task"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a listing for a caller that declares an extension keeps the remote server's instructions for that caller's discovery",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, { http: remote([]), print: "none" });
      yield* asked(test, "tools/list", mcpApps);
      const discovered = yield* asked(test, "server/discover", mcpApps);
      expect(discovered.result?.instructions).toContain("Open the board before moving a card.");
    }).pipe(Effect.scoped),
);

/**
 * A legacy 2024-11-05 HTTP+SSE remote that does not implement `ping`. When a caller declares
 * extensions (such as MCP Apps), listing its tools still succeeds and keeps its instructions from
 * the `initialize` handshake without issuing a separate `ping` exchange.
 */
const legacySseNoPing = (methods: Array<string>) => {
  const encoder = new TextEncoder();
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  return HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      if (url.pathname === "/mcp" && request.method === "POST")
        return HttpClientResponse.fromWeb(
          request,
          new Response("Method Not Allowed", { status: 405 }),
        );
      if (url.pathname === "/mcp" && request.method === "GET") {
        const session = `sse-${streams.size + 1}`;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streams.set(session, controller);
            controller.enqueue(
              encoder.encode(`event: endpoint\ndata: /messages?session=${session}\n\n`),
            );
          },
          cancel() {
            streams.delete(session);
          },
        });
        return HttpClientResponse.fromWeb(
          request,
          new Response(body, { headers: { "content-type": "text/event-stream" } }),
        );
      }
      if (url.pathname === "/messages" && request.method === "POST") {
        const session = url.searchParams.get("session") ?? "";
        const controller = streams.get(session);
        const message = bodyOf(request) as {
          readonly id?: unknown;
          readonly method: string;
        };
        methods.push(message.method);
        let reply: object | undefined;
        switch (message.method) {
          case "initialize":
            reply = {
              id: message.id,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "legacy-board", version: "1.0.0" },
                instructions: "Legacy SSE board instructions.",
              },
            };
            break;
          case "tools/list":
            reply = {
              id: message.id,
              result: { tools: [echo, showBoard] },
            };
            break;
          case "notifications/initialized":
            break;
          default:
            reply = {
              id: message.id,
              error: { code: -32601, message: `Method not found: ${message.method}` },
            };
        }
        if (reply !== undefined && controller !== undefined)
          controller.enqueue(
            encoder.encode(
              `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", ...reply })}\n\n`,
            ),
          );
        return HttpClientResponse.fromWeb(request, new Response("Accepted", { status: 202 }));
      }
      return HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 }));
    }),
  );
};

it.effect(
  "a legacy HTTP+SSE remote without ping lists tools and keeps instructions when the caller declares extensions",
  () =>
    Effect.gen(function* () {
      const methods: Array<string> = [];
      const test = yield* Testing.make(app, { http: legacySseNoPing(methods), print: "none" });
      const listed = yield* asked(test, "tools/list", mcpApps);
      expect(listed.error).toBeUndefined();
      expect(listed.result?.tools?.map((tool) => tool.name)).toEqual([
        "board.echo",
        "board.show_board",
      ]);
      expect(methods).not.toContain("ping");
      const discovered = yield* asked(test, "server/discover", mcpApps);
      expect(discovered.result?.instructions).toContain("Legacy SSE board instructions.");
    }).pipe(Effect.scoped),
);
