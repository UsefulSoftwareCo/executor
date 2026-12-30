import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { Tools, ToolsLive } from "./tools.ts";

export const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "x-webhook-route",
      version: "1.0.0",
      instructions:
        "Direct messages X delivers to the caller's linked account. my_messages lists them.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
