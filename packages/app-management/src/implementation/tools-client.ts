import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { McpWhoami, mcpWhoamiPath } from "@executor-js/mcp-auth/grants";
import { Console, Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  AppClientError,
  HostRequestFailed,
  ToolCallRefused,
  ToolsSignInRequired,
  WhoamiUnavailable,
} from "../client-error.ts";
import { authorizedFetch, mcpPath, refusedRequest, unansweredRequest } from "./host-request.ts";
import type { ToolsTarget } from "./hosts.ts";
import { signInRequestInit } from "./node-auth.ts";

const toolResponseTimeoutMs = 15 * 60_000;

const clientInfo = {
  name: "executor-cli",
  version: process.env.EXECUTOR_BUILD_VERSION ?? "0.0.0-dev",
};

const toolFailure =
  <E>(target: ToolsTarget<E>, tool: string, failures: ReadonlyArray<unknown>) =>
  (error: unknown) => {
    const http = error instanceof StreamableHTTPError;
    const refused = refusedRequest(target, failures, {
      status: http ? error.code : undefined,
      unreadable: http,
    });
    if (refused !== undefined) return refused;
    if (error instanceof McpError)
      return new ToolCallRefused({
        tool,
        reason: "protocol",
        code: error.code,
        message: error.message.replace(/^MCP error -?\d+: /u, ""),
      });
    return unansweredRequest(target);
  };

const TextBlock = Schema.Struct({ type: Schema.Literal("text"), text: Schema.String });
const decodeText = Schema.decodeUnknownOption(TextBlock);
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

export const McpSession = Schema.Struct({ id: Schema.String, protocolVersion: Schema.String });
export type McpSession = typeof McpSession.Type;

export const callTool = <E>(
  target: ToolsTarget<E>,
  tool: string,
  input: Record<string, unknown>,
  session?: McpSession,
) =>
  Effect.gen(function* () {
    const failures: Array<unknown> = [];
    const failed = toolFailure(target, tool, failures);
    const transport = new StreamableHTTPClientTransport(new URL(target.url), {
      fetch: authorizedFetch(target, failures),
      ...(session === undefined ? {} : { sessionId: session.id }),
    });
    if (session !== undefined) transport.setProtocolVersion(session.protocolVersion);
    const client = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          const client = new Client(clientInfo);
          const connected: Omit<StreamableHTTPClientTransport, "sessionId"> = transport;
          await client.connect(connected);
          return client;
        },
        catch: failed,
      }),
      (client) => Effect.promise(() => client.close()),
    );
    const result = yield* Effect.tryPromise({
      try: () =>
        client.callTool({ name: tool, arguments: input }, undefined, {
          timeout: toolResponseTimeoutMs,
        }),
      catch: failed,
    });
    const used =
      transport.sessionId === undefined || transport.protocolVersion === undefined
        ? Option.none<McpSession>()
        : Option.some({ id: transport.sessionId, protocolVersion: transport.protocolVersion });
    const texts = (Array.isArray(result.content) ? result.content : []).flatMap((block) =>
      Option.toArray(decodeText(block)).map(({ text }) => text),
    );
    if (result.isError === true)
      return yield* new ToolCallRefused({ tool, reason: "tool", message: texts.join("\n") });
    const content: ReadonlyArray<unknown> = Array.isArray(result.content) ? result.content : [];
    if (result.structuredContent !== undefined)
      return { value: result.structuredContent, content, session: used };
    const first = texts[0];
    const json = first === undefined ? Option.none() : decodeJson(first);
    if (Option.isNone(json))
      return yield* new HostRequestFailed({
        reason: "response",
        method: "POST",
        path: mcpPath(target),
      });
    return { value: json.value, content, session: used };
  }).pipe(Effect.scoped);

export const printJson = (value: unknown) => Console.log(JSON.stringify(value, null, 2));

export const describeAccess = (access: McpWhoami["access"]) => {
  const apps = (count: number) => `${count} ${count === 1 ? "app" : "apps"}`;
  switch (access.kind) {
    case "all":
      return "every app";
    case "connection":
      return `connection ${access.name} (${apps(access.apps)})`;
    case "tools":
      return `selected tools of ${apps(access.apps)}`;
  }
};

export const whoami = <E>(target: ToolsTarget<E>) =>
  Effect.gen(function* () {
    const url = new URL(mcpWhoamiPath, target.url);
    const token = yield* target.token;
    const response = yield* HttpClient.execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeaders(target.headers(url)),
        HttpClientRequest.bearerToken(token),
      ),
    ).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, signInRequestInit),
      Effect.provide(FetchHttpClient.layer),
      Effect.mapError(
        () => new HostRequestFailed({ reason: "network", method: "GET", path: url.pathname }),
      ),
    );
    if (response.status === 404) return yield* new WhoamiUnavailable({ host: target.host });
    if (response.status === 401)
      return yield* new ToolsSignInRequired({ host: target.host, profile: target.profile });
    if (response.status === 403) return yield* new AppClientError({ reason: "forbidden" });
    if (response.status !== 200)
      return yield* new HostRequestFailed({
        reason: "status",
        method: "GET",
        path: url.pathname,
        status: response.status,
      });
    return yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(McpWhoami)),
      Effect.mapError(
        () => new HostRequestFailed({ reason: "response", method: "GET", path: url.pathname }),
      ),
    );
  });
