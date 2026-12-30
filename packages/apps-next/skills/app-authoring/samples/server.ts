// #region server
import { McpServer } from "apps";
import { Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { Items, ItemsLive } from "./tools.ts";

export const Mcp = McpServer.toolkit(Items).pipe(
  Layer.provide(ItemsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "items",
      version: "1.0.0",
      instructions: "Each member keeps a list. add_item adds to it; list_items reads it.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
// #endregion server
