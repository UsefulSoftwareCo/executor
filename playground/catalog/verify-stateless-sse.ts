import assert from "node:assert/strict";
import { detectMcpAccess } from "@executor-js/catalog";
import { httpsOnlyUrlPolicy } from "@executor-js/utils/url-policy";
import { Console, Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

const sseMessage = (payload: unknown) => `event: message\ndata: ${JSON.stringify(payload)}\n\n`;

const battleTrainingUrl = "https://api.battle.training/mcp";

const requests: Array<{ method: string; url: string; rpcMethod?: string }> = [];

const mockClient = HttpClient.make((request) =>
  Effect.gen(function* () {
    const bodyText =
      request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : undefined;
    const parsed =
      bodyText !== undefined ? (JSON.parse(bodyText) as { method?: string; id?: number }) : {};

    requests.push({
      method: request.method,
      url: request.url,
      ...(parsed.method !== undefined ? { rpcMethod: parsed.method } : {}),
    });

    if (request.method === "POST" && parsed.method === "initialize") {
      return HttpClientResponse.fromWeb(
        request,
        new Response(
          sseMessage({
            jsonrpc: "2.0",
            id: parsed.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: "battle.training", version: "0.1.0" },
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );
    }

    if (request.method === "POST" && parsed.method === "notifications/initialized") {
      return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }));
    }

    if (request.method === "POST" && parsed.method === "tools/list") {
      return HttpClientResponse.fromWeb(
        request,
        new Response(
          sseMessage({
            jsonrpc: "2.0",
            id: parsed.id,
            result: {
              tools: [
                { name: "get_started", description: "Entry point for battle.training" },
                { name: "list_ladders", description: "List available combat ladders" },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );
    }

    return HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 }));
  }),
);

await Effect.runPromise(
  Effect.gen(function* () {
    const detection = yield* detectMcpAccess(
      { url: battleTrainingUrl, discovery: battleTrainingUrl },
      { egress: { policy: httpsOnlyUrlPolicy, client: mockClient } },
    );

    assert.equal(detection._tag, "Anonymous");
    assert.equal(
      requests.some((request) => request.method === "DELETE"),
      false,
    );
    assert.deepEqual(
      requests.filter((request) => request.method === "POST").map((request) => request.rpcMethod),
      ["initialize", "notifications/initialized", "tools/list"],
    );

    const mcpSignals = detection.signals.filter((signal) => signal._tag === "McpRequest");
    assert.deepEqual(
      mcpSignals.map((signal) => ({
        method: signal.method,
        media: signal.media,
        answer: signal.answer,
      })),
      [
        { method: "initialize", media: "event-stream", answer: "result" },
        { method: "tools/list", media: "event-stream", answer: "result" },
      ],
    );

    yield* Console.log("PASS: detectMcpAccess handles stateless SSE battle.training MCP server");
  }),
);
