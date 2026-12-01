import { McpServer, Session } from "apps";
import { Effect } from "effect";
import { McpSchema } from "effect/ai";

export const Me = McpServer.toolCatalog({
  list: Session.current.pipe(
    Effect.map((session) => [
      new McpSchema.Tool({
        name: `me.${session.user.id}`,
        description: "Who is calling",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true },
      }),
    ]),
    Effect.catchTag("NoSession", (error) =>
      Effect.fail(
        new McpSchema.McpErrorBase({
          code: -32001,
          message: error.message,
          data: { reason: "caller-required" },
        }),
      ),
    ),
  ),
  call: (name) =>
    Session.current.pipe(
      Effect.map((session) =>
        name === `me.${session.user.id}`
          ? McpSchema.CallToolResult.make({
              content: [McpSchema.TextContent.make({ type: "text", text: session.user.id })],
              structuredContent: { user: session.user.id },
            })
          : undefined,
      ),
      Effect.catchTag("NoSession", (error) =>
        Effect.fail(new McpSchema.InternalError({ message: error.message })),
      ),
    ),
});
