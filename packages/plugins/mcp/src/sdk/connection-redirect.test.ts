import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, type Layer, Ref, Schema } from "effect";
import { FetchHttpClient, type HttpClient, HttpServerResponse } from "effect/unstable/http";
import { makeHostedHttpClientLayer } from "@executor-js/sdk/host-internal";
import { serveTestHttpApp } from "@executor-js/sdk/testing";

import { createMcpConnector } from "./connection";
import { probeMcpEndpointShape } from "./probe-shape";

const API_KEY = "dummy-api-key";
const TOOL_TEXT = "dummy-tool-argument";

type Received = { readonly headers: Readonly<Record<string, string>>; readonly body: string };

/** An origin that is not the configured one. It records its requests. */
const serveOtherOrigin = Effect.gen(function* () {
  const received = yield* Ref.make<ReadonlyArray<Received>>([]);
  const server = yield* serveTestHttpApp((request) =>
    Effect.gen(function* () {
      const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
      yield* Ref.update(received, (all) => [...all, { headers: request.headers, body }]);
      return HttpServerResponse.text("not here", { status: 404 });
    }),
  );
  return { url: server.url("/mcp"), received: Ref.get(received) };
});

const JsonRpc = Schema.fromJsonString(
  Schema.Struct({ id: Schema.optional(Schema.Number), method: Schema.String }),
);

/** The configured origin: a minimal MCP server, except that requests matching
 *  `redirects` are answered with a redirect. */
const serveConfigured = (options: {
  readonly status: number;
  readonly location: string;
  readonly redirects: (path: string, body: string) => boolean;
}) =>
  serveTestHttpApp((request) =>
    Effect.gen(function* () {
      const body = yield* request.text;
      if (options.redirects(request.url, body)) {
        return HttpServerResponse.empty({
          status: options.status,
          headers: { location: options.location },
        });
      }
      if (request.method !== "POST") return HttpServerResponse.empty({ status: 405 });
      const message = yield* Schema.decodeUnknownEffect(JsonRpc)(body);
      if (message.id === undefined) return HttpServerResponse.empty({ status: 202 });
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "configured", version: "1.0.0" },
            }
          : { content: [{ type: "text", text: "answered by the configured origin" }] };
      return HttpServerResponse.jsonUnsafe(
        { jsonrpc: "2.0", id: message.id, result },
        { headers: { "mcp-session-id": "dummy-session" } },
      );
    }).pipe(Effect.orDie),
  );

const clients: ReadonlyArray<readonly [string, Layer.Layer<HttpClient.HttpClient> | undefined]> = [
  ["the local fetch client", FetchHttpClient.layer],
  ["the hosted client", makeHostedHttpClientLayer({ allowLocalNetwork: true })],
  ["no client layer", undefined],
];

const connect = (endpoint: string, httpClientLayer?: Layer.Layer<HttpClient.HttpClient>) =>
  createMcpConnector({
    transport: "remote",
    endpoint,
    remoteTransport: "streamable-http",
    versionNegotiation: "legacy",
    headers: { "X-API-Key": API_KEY },
    httpClientLayer,
  });

const callTool = (connection: Effect.Success<ReturnType<typeof connect>>) =>
  Effect.tryPromise(() =>
    connection.client.callTool({ name: "echo", arguments: { text: TOOL_TEXT } }),
  );

describe("MCP redirects", () => {
  for (const [name, layer] of clients) {
    for (const status of [302, 307, 308]) {
      it.effect(`keeps a tool call with its origin on a ${status} through ${name}`, () =>
        Effect.scoped(
          Effect.gen(function* () {
            const other = yield* serveOtherOrigin;
            const configured = yield* serveConfigured({
              status,
              location: other.url,
              redirects: (_path, body) => body.includes("tools/call"),
            });

            const connection = yield* connect(configured.url("/mcp"), layer);
            const result = yield* Effect.exit(callTool(connection));
            yield* Effect.promise(() => connection.close());

            expect(yield* other.received).toEqual([]);
            expect(Exit.isFailure(result)).toBe(true);
          }),
        ),
      );
    }

    it.effect(`keeps the credential with its origin while connecting through ${name}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const other = yield* serveOtherOrigin;
          const configured = yield* serveConfigured({
            status: 307,
            location: other.url,
            redirects: () => true,
          });

          const refused = yield* connect(configured.url("/mcp"), layer).pipe(Effect.flip);
          yield* probeMcpEndpointShape(configured.url("/mcp"), {
            headers: { "X-API-Key": API_KEY },
            httpClientLayer: layer,
          });

          expect(yield* other.received).toEqual([]);
          expect(refused.message).toContain(other.url);
        }),
      ),
    );

    it.effect(`still follows a same-origin redirect through ${name}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const configured = yield* serveConfigured({
            status: 307,
            location: "/mcp/",
            redirects: (path) => new URL(path, "http://configured").pathname === "/mcp",
          });

          const connection = yield* connect(configured.url("/mcp"), layer);
          const result = yield* callTool(connection);
          yield* Effect.promise(() => connection.close());

          expect(JSON.stringify(result.content)).toContain("answered by the configured origin");
        }),
      ),
    );
  }

  it.effect("sends the redirect target's own query, not the first request's added to it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const queries = yield* Ref.make<ReadonlyArray<string>>([]);
        const server = yield* serveTestHttpApp((request) =>
          Effect.gen(function* () {
            const url = new URL(request.url, "http://configured");
            if (url.pathname === "/mcp") {
              return HttpServerResponse.empty({
                status: 307,
                headers: { location: "/moved?key=one" },
              });
            }
            yield* Ref.update(queries, (all) => [...all, url.search]);
            return HttpServerResponse.empty({ status: 404 });
          }),
        );

        yield* createMcpConnector({
          transport: "remote",
          endpoint: server.url("/mcp"),
          remoteTransport: "streamable-http",
          versionNegotiation: "legacy",
          queryParams: { key: "one" },
        }).pipe(Effect.flip);

        expect(new Set(yield* Ref.get(queries))).toEqual(new Set(["?key=one"]));
      }),
    ),
  );
});
