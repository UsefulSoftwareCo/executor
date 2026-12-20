import { Effect, type Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import { LocalRequestFailed, localDefaults } from "../contracts/local.ts";

const protocolVersion = "2025-06-18";

const ToolsResult = Schema.Struct({
  result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
});

const failed = (detail: string) => new LocalRequestFailed({ operation: "mcp", detail });

const payload = (response: HttpClientResponse.HttpClientResponse) =>
  response.text.pipe(
    Effect.map((text) => {
      const type = response.headers["content-type"] ?? "";
      if (!type.includes("text/event-stream")) return text;
      const data = text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim());
      return data.at(-1) ?? "";
    }),
    Effect.mapError((error) => failed(error.message)),
  );

export const listTools = (mcpUrl: string, apiKey: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const send = (body: unknown, session: string | undefined) =>
      client
        .execute(
          HttpClientRequest.post(mcpUrl).pipe(
            HttpClientRequest.bearerToken(apiKey),
            HttpClientRequest.setHeaders({
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": protocolVersion,
              ...(session === undefined ? {} : { "mcp-session-id": session }),
            }),
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        )
        .pipe(
          Effect.timeout(`${localDefaults.requestWithinSeconds} seconds`),
          Effect.mapError((error) => failed(error.message)),
          Effect.filterOrElse(
            (response) => response.status < 300,
            (response) => Effect.fail(failed(`HTTP ${response.status}`)),
          ),
        );
    const initialized = yield* send(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "executor-lab", version: "0" },
        },
      },
      undefined,
    );
    const session = initialized.headers["mcp-session-id"];
    yield* payload(initialized);
    yield* send({ jsonrpc: "2.0", method: "notifications/initialized" }, session).pipe(
      Effect.flatMap(payload),
    );
    const listed = yield* send({ jsonrpc: "2.0", id: 2, method: "tools/list" }, session);
    const text = yield* payload(listed);
    const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ToolsResult))(
      text,
    ).pipe(Effect.mapError(() => failed("tools/list did not return a tool list")));
    return decoded.result.tools.map((tool) => tool.name);
  });
