import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Cause, Effect, Exit, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const echo = {
  name: "echo",
  description: "Echo the text back",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};

const answer = (
  request: Parameters<typeof HttpClientResponse.fromWeb>[0],
  id: unknown,
  body: object,
  session?: string,
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), {
      headers: {
        "content-type": "application/json",
        ...(session ? { "mcp-session-id": session } : {}),
      },
    }),
  );

/** A remote that speaks only 2025-11-25, as most do today. */
const older = HttpClient.make((request) =>
  Effect.sync(() => {
    const message =
      request.body._tag === "Uint8Array"
        ? JSON.parse(new TextDecoder().decode(request.body.body))
        : {};
    if (request.method === "DELETE")
      return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
    if (request.method !== "POST")
      return HttpClientResponse.fromWeb(
        request,
        new Response("No server-initiated stream", { status: 405 }),
      );
    if (message.id === undefined)
      return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }));
    switch (message.method) {
      case "initialize":
        return answer(
          request,
          message.id,
          {
            result: {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "older", version: "1.0.0" },
            },
          },
          "s1",
        );
      case "tools/list":
        return answer(request, message.id, { result: { tools: [echo] } });
      case "tools/call":
        return answer(request, message.id, {
          result: { content: [{ type: "text", text: message.params.arguments.text }] },
        });
      default:
        return answer(request, message.id, {
          error: { code: -32601, message: "Method not found" },
        });
    }
  }),
);

/** A 2026-07-28 remote whose tools/list answer leaves out ttlMs and cacheScope. */
const newerWithoutCache = HttpClient.make((request) =>
  Effect.sync(() => {
    const message =
      request.body._tag === "Uint8Array"
        ? JSON.parse(new TextDecoder().decode(request.body.body))
        : {};
    switch (request.headers["mcp-method"]) {
      case "server/discover":
        return answer(request, message.id, {
          result: {
            resultType: "complete",
            ttlMs: 0,
            cacheScope: "private",
            supportedVersions: ["2026-07-28"],
            capabilities: { tools: {} },
            _meta: { "io.modelcontextprotocol/serverInfo": { name: "newer", version: "1.0.0" } },
          },
        });
      case "tools/list":
        return answer(request, message.id, { result: { resultType: "complete", tools: [echo] } });
      case "tools/call":
        return answer(request, message.id, {
          result: {
            resultType: "complete",
            content: [{ type: "text", text: message.params.arguments.text }],
          },
        });
      default:
        return answer(request, message.id, {
          error: { code: -32601, message: "Method not found" },
        });
    }
  }),
);

const server = McpServer.layerHttpRequestScoped({
  name: "remote-plain",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});
const alone = RemoteMcp.proxy({
  url: "https://remote.example.test/mcp",
  prefix: "remote",
  description: "A plain remote.",
}).pipe(Layer.provide(server));

it.effect("a remote that speaks only 2025-11-25 lists its tools and answers a call", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(alone, { http: older, print: "none" });
    expect((yield* test.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual(["remote.echo"]);
    expect((yield* test.callTool("remote.echo", { text: "hi" }, { as: "u1" })).text).toBe("hi");
  }).pipe(Effect.scoped),
);

it.effect(
  "a 2026-07-28 remote whose tools/list answer leaves out ttlMs and cacheScope fails that part's listing, and a call by name still runs",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(alone, { http: newerWithoutCache, print: "none" });
      const listed = yield* Effect.exit(test.listTools({ as: "u1" }));
      expect(Exit.isFailure(listed)).toBe(true);
      expect(String(Exit.isFailure(listed) ? Cause.squash(listed.cause) : "")).toContain(
        'The remote MCP server under "remote" did not list its tools (failed)',
      );
      const warnings = (yield* test.logs).filter((line) => line.level === "Warn");
      expect(warnings.map((line) => line.message)).toContain(
        'The remote MCP server under "remote" answered tools/list without fields the protocol requires: ttlMs',
      );
      expect(JSON.stringify(warnings)).not.toContain("echo");
      expect((yield* test.callTool("remote.echo", { text: "hi" }, { as: "u1" })).text).toBe("hi");
    }).pipe(Effect.scoped),
);
