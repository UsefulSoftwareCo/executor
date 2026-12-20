import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { Tools, ToolsLive } from "./tools.ts";

export const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "coffee-chats",
      version: "1.0.0",
      instructions:
        "The owner's coffee chat bookings. People book at the public page (booking_page) from the owner's free times; list_bookings shows them and cancel_booking cancels one.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
