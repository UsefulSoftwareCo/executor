import { Mcp, McpServer } from "apps";
import { Layer } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";

export const app = Mcp.proxy({
  prefix: "local",
  client: McpClient.layerStdio({
    name: "my-app",
    version: "1.0.0",
    protocol: McpProtocol.v2025_11_25,
    command: ChildProcess.make("node", ["/path/to/server.mjs"]),
  }),
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "my-app",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
