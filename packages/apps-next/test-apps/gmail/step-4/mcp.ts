import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { MailTools, MailToolsLive } from "./tools.ts";

export const instructions =
  "Gmail for the person calling, through their own linked Gmail account. search_mail takes Gmail's query syntax and returns message ids; read_mail reads one; label_mail adds or removes label ids (remove INBOX to archive); send_mail holds an email before sending it, for the SEND_HOLD setting; cancel_send cancels a held one and held_sends lists them. add_note keeps a note on an email; list_notes reads them back. Newsletters are archived as they arrive; newsletter_status says how, and push_address is the address for Gmail's Pub/Sub push.";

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
