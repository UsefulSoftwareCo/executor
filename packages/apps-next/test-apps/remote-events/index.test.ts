import { expect, it } from "@effect/vitest";
import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const opened = {
  name: "issue.opened",
  description: "An issue was opened",
  delivery: ["webhook", "push"],
  inputSchema: { type: "object", properties: { repo: { type: "string" } } },
  payloadSchema: { type: "object", properties: { title: { type: "string" } } },
};
const pushOnly = {
  name: "issue.typing",
  description: "Someone is typing",
  delivery: ["push"],
  inputSchema: { type: "object" },
};

const respond = (
  request: Parameters<typeof HttpClientResponse.fromWeb>[0],
  id: unknown,
  body: object,
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), {
      headers: { "content-type": "application/json" },
    }),
  );

/** A 2026-07-28 remote with events, keeping every events request it is sent. */
const eventsRemote = () => {
  const received: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const message =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : {};
      const method = request.headers["mcp-method"];
      if (method?.startsWith("events/")) {
        const { _meta, ...params } = message.params ?? {};
        received.push({ method, params });
      }
      switch (method) {
        case "server/discover":
          return respond(request, message.id, {
            result: {
              resultType: "complete",
              ttlMs: 0,
              cacheScope: "private",
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {}, events: {} },
              _meta: { "io.modelcontextprotocol/serverInfo": { name: "events", version: "1.0.0" } },
            },
          });
        case "tools/list":
          return respond(request, message.id, {
            result: { resultType: "complete", ttlMs: 0, cacheScope: "private", tools: [] },
          });
        case "events/list":
          return respond(request, message.id, { result: { events: [opened, pushOnly] } });
        case "events/subscribe":
          return message.params.name === "issue.opened"
            ? respond(request, message.id, {
                result: {
                  id: "remote-sub-1",
                  refreshBefore: "2026-12-04T00:00:00.000Z",
                  cursor: null,
                },
              })
            : respond(request, message.id, {
                error: {
                  code: -32011,
                  message: "No event with this name",
                  data: { kind: "event" },
                },
              });
        case "events/unsubscribe":
          return respond(request, message.id, { result: {} });
        default:
          return respond(request, message.id, {
            error: { code: -32601, message: "Method not found" },
          });
      }
    }),
  );
  return { http, received };
};

const app = RemoteMcp.proxy({ url: "https://events.example.test/mcp", prefix: "gh" }).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "remote-events",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const Answer = Schema.Struct({
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
});

const rpc = (test: Testing.TestApp, method: string, params: object) =>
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
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": { name: "probe", version: "1.0.0" },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      { as: "u1" },
    );
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Answer))(
      yield* Effect.promise(() => response.text()),
    );
  });

const delivery = {
  mode: "webhook",
  url: "https://executor.example.test/events/relay/evs_1",
  secret: "whsec_c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0",
};

it.effect(
  "the app lists a remote's webhook events under the part's prefix and advertises the events capability",
  () =>
    Effect.gen(function* () {
      const remote = eventsRemote();
      const test = yield* Testing.make(app, { http: remote.http, print: "none" });
      const discovered = yield* rpc(test, "server/discover", {});
      expect(discovered.result).toMatchObject({ capabilities: { events: {} } });
      const listed = yield* rpc(test, "events/list", {});
      expect(listed.result).toEqual({
        events: [{ ...opened, name: "gh.issue.opened", delivery: ["webhook"] }],
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "events/subscribe and events/unsubscribe reach the remote under its own name with the delivery as given, and its grant and refusals come back",
  () =>
    Effect.gen(function* () {
      const remote = eventsRemote();
      const test = yield* Testing.make(app, { http: remote.http, print: "none" });
      const granted = yield* rpc(test, "events/subscribe", {
        name: "gh.issue.opened",
        arguments: { repo: "acme/api" },
        delivery,
        ttlMs: 60_000,
      });
      expect(granted.result).toEqual({
        id: "remote-sub-1",
        refreshBefore: "2026-12-04T00:00:00.000Z",
        cursor: null,
      });
      const refused = yield* rpc(test, "events/subscribe", { name: "gh.issue.typing", delivery });
      expect(refused.error).toMatchObject({
        code: -32011,
        message:
          'The remote MCP server under "gh" did not subscribe to gh.issue.typing: No event with this name',
        data: { kind: "event" },
      });
      const elsewhere = yield* rpc(test, "events/subscribe", { name: "other.thing", delivery });
      expect(elsewhere.error).toMatchObject({ code: -32011, message: "No event with this name" });
      const left = yield* rpc(test, "events/unsubscribe", {
        name: "gh.issue.opened",
        arguments: { repo: "acme/api" },
        delivery: { mode: "webhook", url: delivery.url },
      });
      expect(left.result).toEqual({});
      expect(remote.received.filter((entry) => entry.method !== "events/list")).toEqual([
        {
          method: "events/subscribe",
          params: {
            name: "issue.opened",
            arguments: { repo: "acme/api" },
            delivery,
            ttlMs: 60_000,
          },
        },
        { method: "events/subscribe", params: { name: "issue.typing", delivery } },
        {
          method: "events/unsubscribe",
          params: {
            name: "issue.opened",
            arguments: { repo: "acme/api" },
            delivery: { mode: "webhook", url: delivery.url },
          },
        },
      ]);
    }).pipe(Effect.scoped),
);
