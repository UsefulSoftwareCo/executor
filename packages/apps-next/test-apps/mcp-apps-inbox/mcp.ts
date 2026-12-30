import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { InboxTools, InboxToolsLive } from "./tools.ts";
import { InboxView } from "./view.ts";

export const Mcp = Layer.mergeAll(
  McpServer.toolkit(InboxTools).pipe(Layer.provide(InboxToolsLive)),
  InboxView,
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "mcp-apps-inbox",
      version: "1.0.0",
      instructions:
        "list_inbox lists the caller's recent Gmail messages; a client that supports MCP Apps shows them as a list.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
