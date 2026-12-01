import { McpServer } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";

// #region mcp-app
// An MCP App: a tool whose `_meta.ui` names a `ui://` page, and that page served as a resource.
// A client that supports MCP Apps (through `/mcp/apps/<app slug>`) shows the page with the
// tool's result; others get the result alone.
const listUri = "ui://items/list.html";
const mcpAppMimeType = "text/html;profile=mcp-app";

export const ShowItems = Tool.make("show_items", {
  description: "The caller's items, shown as a list by clients that support MCP Apps",
  success: Schema.Struct({
    items: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Meta, { ui: { resourceUri: listUri } });

export const ItemTools = Toolkit.make(ShowItems);
export const ItemToolsLive = ItemTools.toLayer({
  // The page renders from this result's structuredContent: a handler can't set the result's own `_meta`.
  show_items: () => Effect.succeed({ items: [{ id: "1", text: "milk" }] }),
});

// The page speaks the MCP Apps handshake with its host, then renders each tool result it is sent.
const script = `
let id = 0;
const send = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
window.addEventListener("message", ({ data }) => {
  if (data?.jsonrpc !== "2.0") return;
  if (data.id === 1) send({ method: "ui/notifications/initialized" });
  if (data.method === "ui/notifications/tool-result") {
    const items = data.params?.structuredContent?.items ?? [];
    document.getElementById("items").replaceChildren(
      ...items.map((item) => Object.assign(document.createElement("li"), { textContent: item.text })),
    );
  }
});
send({
  id: ++id,
  method: "ui/initialize",
  params: { protocolVersion: "2026-01-26", appInfo: { name: "items", version: "1.0.0" }, appCapabilities: {} },
});
`;

export const ItemList = McpServer.resource({
  uri: listUri,
  name: "Items",
  mimeType: mcpAppMimeType,
  content: Effect.succeed({
    contents: [
      {
        uri: listUri,
        mimeType: mcpAppMimeType,
        text: `<!doctype html><html><body><ul id="items"></ul><script>${script}</script></body></html>`,
        _meta: { ui: { prefersBorder: true } },
      },
    ],
  }),
});
// Mount both on the app's MCP server:
// Layer.mergeAll(McpServer.toolkit(ItemTools).pipe(Layer.provide(ItemToolsLive)), ItemList)
// #endregion mcp-app
