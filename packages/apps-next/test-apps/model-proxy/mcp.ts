import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { ModelTools, ModelToolsLive } from "./tools.ts";

export const Mcp = McpServer.toolkit(ModelTools).pipe(
  Layer.provide(ModelToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "model-proxy",
      version: "1.0.0",
      instructions:
        "ask_model asks the organisation's model a question, moving to the next linked key when one is rate limited.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
