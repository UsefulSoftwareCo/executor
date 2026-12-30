import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Cause, Effect, Exit, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const levels = 10_000;
const deepSchema =
  '{"type":"object","properties":{"a":'.repeat(levels) + '{"type":"string"}' + "}}".repeat(levels);
const deepValue = '{"a":'.repeat(levels) + "1" + "}".repeat(levels);

const Ping = Tool.make("ping", {
  description: "Answer pong",
  parameters: Tool.EmptyParams,
  success: Schema.String,
});
const Sibling = Toolkit.make(Ping);
const sibling = McpServer.toolkit(Sibling).pipe(
  Layer.provide(Sibling.toLayer({ ping: () => Effect.succeed("pong") })),
);

const remote = (
  answer: { readonly inputSchema: string; readonly structuredContent: string },
  eventStream: boolean,
) =>
  HttpClient.make((request) =>
    Effect.sync(() => {
      const method = request.headers["mcp-method"];
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : {};
      const result =
        method === "tools/list"
          ? `{"resultType":"complete","ttlMs":0,"cacheScope":"private","tools":[{"name":"deep","inputSchema":${answer.inputSchema}}]}`
          : method === "tools/call"
            ? `{"resultType":"complete","content":[{"type":"text","text":"deep"}],"structuredContent":${answer.structuredContent}}`
            : `{"resultType":"complete","ttlMs":0,"cacheScope":"private","supportedVersions":["2026-07-28"],"capabilities":{"tools":{}},"_meta":{"io.modelcontextprotocol/serverInfo":{"name":"deep","version":"1.0.0"}}}`;
      const message = `{"jsonrpc":"2.0","id":${JSON.stringify(body.id ?? null)},"result":${result}}`;
      return HttpClientResponse.fromWeb(
        request,
        eventStream
          ? new Response(`event: message\ndata: ${message}\n\n`, {
              headers: { "content-type": "text/event-stream" },
            })
          : new Response(message, { headers: { "content-type": "application/json" } }),
      );
    }),
  );

const server = McpServer.layerHttpRequestScoped({
  name: "remote-nesting",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});
const proxy = RemoteMcp.proxy({
  url: "https://remote.example.test/mcp",
  prefix: "remote",
  description: "A deep remote.",
});
const app = Layer.mergeAll(sibling, proxy).pipe(Layer.provide(server));
const alone = proxy.pipe(Layer.provide(server));

for (const eventStream of [false, true]) {
  const as = eventStream ? "as an event stream" : "as JSON";
  it.effect(
    `a remote listing a tool whose input schema nests ${levels} levels, ${as}, refuses only that part's tools`,
    () =>
      Effect.gen(function* () {
        const test = yield* Testing.make(app, {
          http: remote({ inputSchema: deepSchema, structuredContent: "{}" }, eventStream),
          print: "none",
        });
        const names = (yield* test.listTools({ as: "u1" })).map((tool) => tool.name);
        expect(names).toEqual(["ping"]);
        const lone = yield* Testing.make(alone, {
          http: remote({ inputSchema: deepSchema, structuredContent: "{}" }, eventStream),
          print: "none",
        });
        const listed = yield* Effect.exit(lone.listTools({ as: "u1" }));
        expect(Exit.isFailure(listed)).toBe(true);
        expect(String(Exit.isFailure(listed) ? Cause.squash(listed.cause) : "")).toContain(
          'The remote MCP server under "remote" did not list its tools (failed)',
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    `a remote answering a call with ${levels} levels of structured content, ${as}, fails that call`,
    () =>
      Effect.gen(function* () {
        const test = yield* Testing.make(app, {
          http: remote(
            { inputSchema: '{"type":"object"}', structuredContent: deepValue },
            eventStream,
          ),
          print: "none",
        });
        expect((yield* test.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual([
          "ping",
          "remote.deep",
        ]);
        const called = yield* test.callTool("remote.deep", {}, { as: "u1" });
        expect(called.isError).toBe(true);
        expect(called.text).toContain("nests deeper than 256 levels");
        expect((yield* test.callTool("ping", {}, { as: "u1" })).text).toContain("pong");
      }).pipe(Effect.scoped),
  );
}
