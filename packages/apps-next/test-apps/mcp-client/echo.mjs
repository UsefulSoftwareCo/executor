import { existsSync } from "node:fs";
import { createInterface } from "node:readline";

const echo = {
  name: "echo",
  description: "Repeat",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" }, user: { type: "string" } },
    required: ["text", "user"],
  },
  outputSchema: { type: "object", properties: { echo: { type: "string" } } },
  annotations: {
    readOnlyHint: !existsSync(new URL("./writable", import.meta.url)),
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  _meta: { "example.org/label": "echo", "io.executor/revision": "spoof" },
};

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const respond = (reply) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\n");
  switch (method) {
    case "initialize":
      respond({
        result: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "echo", version: "1.0.0" },
        },
      });
      break;
    case "tools/list":
      respond({ result: { tools: [echo, { ...echo, name: "blocked" }] } });
      break;
    case "tools/call": {
      const { text, user } = params.arguments;
      if ((params.name !== "echo" && params.name !== "blocked") || !text)
        respond({ error: { code: -32602, message: "Invalid echo", data: { field: "text" } } });
      else
        respond({
          result: {
            content: [{ type: "text", text: "stdio:" + text }],
            structuredContent: { echo: user + ":" + text },
            isError: text === "fail",
          },
        });
      break;
    }
    default:
      respond({ error: { code: -32601, message: "Unknown method" } });
  }
}
