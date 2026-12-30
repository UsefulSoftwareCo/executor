import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { BackfillTools, BackfillToolsLive } from "./backfill-tools.ts";
import { MessageTools, MessageToolsLive } from "./tools.ts";

export const instructions =
  "X direct messages for the person calling, through their own linked X account. Reads come from the app's own copy, kept current by X's webhook and a backfill, so they cost no X requests: list_conversations, read_conversation, get_attachment. send_message sends as the caller. start_backfill copies the whole history within X's rate limit, for hours if need be; backfill_status and cancel_backfill follow and stop it.";

export const Mcp = Layer.mergeAll(
  McpServer.toolkit(MessageTools).pipe(Layer.provide(MessageToolsLive)),
  McpServer.toolkit(BackfillTools).pipe(Layer.provide(BackfillToolsLive)),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "x-direct-messages",
      version: "1.0.0",
      instructions,
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
