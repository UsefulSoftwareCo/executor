import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { Tools, ToolsLive } from "./tools.ts";

export const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "pull-requests",
      version: "1.0.0",
      instructions:
        "Pull requests on the caller's own GitHub repository, as GitHub's webhook sends them. my_pull_requests lists what arrived.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
