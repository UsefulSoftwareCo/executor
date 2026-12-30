import { Effect } from "effect";
import { McpServer } from "effect/ai";
import { inboxPage, inboxUri, mcpAppMimeType } from "./page.ts";

export const InboxView = McpServer.resource({
  uri: inboxUri,
  name: "Inbox",
  description: "A list of the caller's recent mail, shown by a chat client that supports MCP Apps.",
  mimeType: mcpAppMimeType,
  content: Effect.succeed({
    contents: [
      {
        uri: inboxUri,
        mimeType: mcpAppMimeType,
        text: inboxPage,
        _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } } },
      },
    ],
  }),
});
