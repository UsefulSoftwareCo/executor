import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

export const mcpAppMimeType = "text/html;profile=mcp-app";

type CallOptions = Parameters<Client["callTool"]>[1];

export interface McpAppsSession {
  readonly listTools: Effect.Effect<Awaited<ReturnType<Client["listTools"]>>, unknown>;
  readonly readResource: (
    uri: string,
  ) => Effect.Effect<Awaited<ReturnType<Client["readResource"]>>, unknown>;
  readonly callTool: (
    name: string,
    args: Record<string, unknown>,
    options?: CallOptions,
  ) => Effect.Effect<Awaited<ReturnType<Client["callTool"]>>, unknown>;
}

export const connectMcpApps = (endpoint: string, headers: Record<string, string>) =>
  Effect.gen(function* () {
    const client = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new Client(
            { name: "executor-e2e-mcp-apps", version: "1" },
            {
              versionNegotiation: { mode: { pin: "2026-07-28" } },
              capabilities: {
                extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [mcpAppMimeType] } },
              },
            },
          ),
      ),
      (client) => Effect.promise(() => client.close()),
    );
    yield* Effect.tryPromise(() =>
      client.connect(
        new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers } }),
      ),
    );
    return {
      listTools: Effect.tryPromise(() => client.listTools()),
      readResource: (uri) => Effect.tryPromise(() => client.readResource({ uri })),
      callTool: (name: string, args: Record<string, unknown>, options?: CallOptions) =>
        Effect.tryPromise(() => client.callTool({ name, arguments: args }, options)),
    } satisfies McpAppsSession;
  });

export const probeMcp = (endpoint: string, headers: Record<string, string>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          ...headers,
        }),
        HttpClientRequest.bodyJsonUnsafe({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      ),
    );
    return { status: response.status, headers: response.headers, text: yield* response.text };
  }).pipe(Effect.provide(FetchHttpClient.layer));
