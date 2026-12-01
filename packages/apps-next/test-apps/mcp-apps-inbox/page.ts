export const inboxUri = "ui://mcp-apps-inbox/inbox.html";
export const mcpAppMimeType = "text/html;profile=mcp-app";

const script = `
const pending = new Map();
let nextId = 0;
const send = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
const request = (method, params) =>
  new Promise((resolve) => {
    nextId += 1;
    pending.set(nextId, resolve);
    send({ id: nextId, method, params });
  });
const render = (result) => {
  const list = document.getElementById("messages");
  const messages = (result && result.structuredContent && result.structuredContent.messages) || [];
  list.replaceChildren(
    ...messages.map((message) => {
      const item = document.createElement("li");
      item.dataset.id = message.id;
      if (message.unread) item.className = "unread";
      const from = document.createElement("strong");
      from.textContent = message.from;
      const subject = document.createElement("span");
      subject.textContent = message.subject;
      const snippet = document.createElement("small");
      snippet.textContent = message.snippet;
      item.append(from, subject, snippet);
      return item;
    }),
  );
  document.getElementById("count").textContent = String(messages.length);
  document.body.dataset.rendered = "true";
};
window.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || message.jsonrpc !== "2.0") return;
  if (message.id !== undefined && pending.has(message.id)) {
    pending.get(message.id)(message.result);
    pending.delete(message.id);
    return;
  }
  if (message.method === "ui/notifications/tool-result") render(message.params);
});
request("ui/initialize", {
  protocolVersion: "2026-01-26",
  appInfo: { name: "mcp-apps-inbox", version: "1.0.0" },
  appCapabilities: {},
}).then(() => send({ method: "ui/notifications/initialized" }));
`;

export const inboxPage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Inbox</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 0; padding: 12px; }
      ul { list-style: none; margin: 0; padding: 0; }
      li { display: grid; gap: 2px; padding: 8px 0; border-bottom: 1px solid #ddd; }
      li.unread strong { font-weight: 800; }
      small { color: #666; }
    </style>
  </head>
  <body>
    <header><span id="count">0</span> messages</header>
    <ul id="messages"></ul>
    <script>${script}</script>
  </body>
</html>
`;
