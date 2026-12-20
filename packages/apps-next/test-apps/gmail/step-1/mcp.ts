import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { MailTools, MailToolsLive } from "./tools.ts";

export const instructions =
  "Gmail for the person calling, through their own linked Gmail account. search_mail takes Gmail's query syntax and returns message ids; read_mail reads one; label_mail adds or removes label ids (remove INBOX to archive); send_mail sends.";

export const Mcp = McpServer.toolkit(MailTools).pipe(
  Layer.provide(MailToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "gmail",
      version: "1.0.0",
      instructions,
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
