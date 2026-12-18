import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { HttpRouter } from "effect/http";
import { mcpSessionStore } from "../src/infrastructure/mcp-session-store.ts";
import declarations from "./mcp-session-store.verifies.ts";

const sessionId = "6f1c4a52-8d2e-4f6b-9a3e-2b7c1d9e0f43";

const earlierSession = (input: {
  readonly protocolVersion: string;
  readonly elicitation: boolean;
  readonly logLevel: McpSchema.LoggingLevel | undefined;
}) => ({
  initialize: {
    protocolVersion: input.protocolVersion,
    capabilities: input.elicitation
      ? { roots: { listChanged: true }, elicitation: {} }
      : { roots: { listChanged: true } },
    clientInfo: { name: "claude-code", version: "2.1.0" },
  },
  ...(input.logLevel === undefined ? {} : { logLevel: input.logLevel }),
});

const memoryStorage = (rows: Map<string, unknown>) =>
  ({
    kv: {
      get: (key: string) => rows.get(key),
      put: (key: string, value: unknown) => void rows.set(key, value),
      delete: (key: string) => rows.delete(key),
      list: ({ prefix }: { readonly prefix: string }) =>
        [...rows].filter(([key]) => key.startsWith(prefix)),
    },
  }) as unknown as Parameters<typeof mcpSessionStore>[0];

tests(declarations, {
  "earlier-effect-rows-restore": property(
    {
      mode: Schema.Literals(["model", "native", "browser", "automatic"]),
      protocolVersion: Schema.Literals(["2025-11-25", "2025-06-18", "2025-03-26"]),
      elicitation: Schema.Boolean,
      logLevel: Schema.UndefinedOr(McpSchema.LoggingLevel),
    },
    ({ mode, protocolVersion, elicitation, logLevel }) =>
      Effect.gen(function* () {
        const clock = yield* Clock.Clock;
        const at = yield* Clock.currentTimeMillis;
        const key = `mcp-session:${mode}:${sessionId}`;
        const session = earlierSession({ protocolVersion, elicitation, logLevel });
        const rows = new Map<string, unknown>([[key, { at, session }]]);
        const { handler, dispose } = HttpRouter.toWebHandler(
          McpServer.layerHttp({
            name: "Executor",
            version: "0.1.0",
            path: "/mcp",
            protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
            sessions: mcpSessionStore(memoryStorage(rows))(mode),
          }).pipe(Layer.provideMerge(Layer.succeed(Clock.Clock, clock))),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        const ping = (id: number) =>
          Effect.promise(() =>
            handler(
              new Request("http://localhost/mcp", {
                method: "POST",
                headers: {
                  accept: "application/json, text/event-stream",
                  "content-type": "application/json",
                  "mcp-session-id": sessionId,
                  "mcp-protocol-version": protocolVersion,
                },
                body: JSON.stringify({ jsonrpc: "2.0", id, method: "ping" }),
              }),
            ).then(async (response) => ({ status: response.status, body: await response.text() })),
          );
        const first = yield* ping(1);
        expect(first.status).toBe(200);
        expect(first.body).toContain('"result":{}');
        expect(rows.get(key)).toMatchObject({ session });
        expect((yield* ping(2)).status).toBe(200);
      }),
  ),
});
