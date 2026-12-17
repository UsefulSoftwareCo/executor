import { McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import type { HttpClient } from "effect/http";
import { upstream, type UpstreamOptions } from "./upstream.ts";

const server = McpServer.layerHttpRequestScoped({
  name: "remote-parity",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});

export const proxied = (options: Partial<RemoteMcp.Options<HttpClient.HttpClient>> = {}) =>
  RemoteMcp.proxy({
    url: "https://remote.example.test/mcp",
    prefix: "notes",
    description: "A notes server.",
    ...options,
  }).pipe(Layer.provide(server));

export const started = (
  options: UpstreamOptions,
  part: Partial<RemoteMcp.Options<HttpClient.HttpClient>> = {},
) =>
  Effect.gen(function* () {
    const remote = upstream(options);
    const test = yield* Testing.make(proxied(part), { http: remote.http, print: "none" });
    return { remote, test };
  });

interface Reply {
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code: number; readonly message: string };
}

/** One JSON-RPC request to the app's MCP server, as Executor sends it, answered whole. */
export const rpc = (
  test: Testing.TestApp,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  {
    revision,
    extensions,
  }: {
    readonly revision?: string;
    readonly extensions?: Readonly<Record<string, unknown>>;
  } = {},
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
          ...(revision === undefined ? {} : { "x-executor-call": JSON.stringify({ revision }) }),
          ...(name === undefined ? {} : { "mcp-name": name }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": { extensions },
            },
          },
        }),
      }),
      { as: "u1" },
    );
    return (yield* Effect.promise(() => response.json())) as Reply;
  });
