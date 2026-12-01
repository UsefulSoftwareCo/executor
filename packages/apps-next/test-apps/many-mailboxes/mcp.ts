import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { MailboxTools, MailboxToolsLive } from "./tools.ts";

export const instructions =
  "Several Gmail accounts of the person calling, linked under one name. mailboxes lists them with their ids; labels reads one account's labels by its id; pushes lists Gmail's notifications this app has taken, each with the account it reached; push_address is the address for Gmail's Pub/Sub push.";

export const Mcp = McpServer.toolkit(MailboxTools).pipe(
  Layer.provide(MailboxToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "many-mailboxes",
      version: "1.0.0",
      instructions,
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
