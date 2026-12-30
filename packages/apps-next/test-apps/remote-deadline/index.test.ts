import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Cause, Effect, Exit, Fiber, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const url = "https://remote.example.test/mcp";

const silentLister = HttpClient.make((request) =>
  Effect.gen(function* () {
    const method = request.headers["mcp-method"];
    if (method === "tools/list") return yield* Effect.never;
    const body =
      request.body._tag === "Uint8Array"
        ? JSON.parse(new TextDecoder().decode(request.body.body))
        : {};
    return HttpClientResponse.fromWeb(
      request,
      Response.json({
        jsonrpc: "2.0",
        id: body.id ?? null,
        result: {
          resultType: "complete",
          ttlMs: 0,
          cacheScope: "private",
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: {} },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "silent", version: "1.0.0" } },
        },
      }),
    );
  }),
);

const app = RemoteMcp.proxy({
  url,
  prefix: "remote",
  description: "A remote that never lists.",
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "remote-deadline",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect("a remote that never answers tools/list fails that part's listing at its deadline", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, { http: silentLister });
    const listing = yield* Effect.forkChild(Effect.exit(test.listTools({ as: "u1" })));
    yield* test.advance("31 seconds");
    const listed = yield* Fiber.join(listing);
    expect(Exit.isFailure(listed)).toBe(true);
    expect(String(Exit.isFailure(listed) ? Cause.squash(listed.cause) : "")).toContain(
      'The remote MCP server under "remote" did not list its tools',
    );
  }).pipe(Effect.scoped),
);
