/**
 * A starting point for an Executor app: one tool on the app's own MCP server,
 * over one table. The app is its `app` export: an Effect Layer.
 */
import { McpServer, Session } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

const Remember = Tool.make("remember", {
  description: "Remember a note for the caller, and return how many they have",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.Struct({ notes: Schema.Finite }),
  failure: Session.NoSession,
});

const Tools = Toolkit.make(Remember);

const ToolsLive = Tools.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      remember: ({ text }) =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          yield* sql`INSERT INTO notes (user_id, text, created_at) VALUES (${user.id}, ${text}, ${Date.now()})`.pipe(
            Effect.orDie,
          );
          const rows = yield* sql<{
            n: number;
          }>`SELECT count(*) AS n FROM notes WHERE user_id = ${user.id}`.pipe(Effect.orDie);
          return { notes: rows[0]?.n ?? 0 };
        }),
    };
  }),
);

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "my-app",
      version: "1.0.0",
      instructions: "remember stores a note for the person calling.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
