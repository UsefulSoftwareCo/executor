/** Declares an event with McpServer.event and registers it on no server, so a deploy refuses it. */
import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";

export const Opened = McpServer.event("issue.opened", {
  description: "An issue was opened.",
  payload: Schema.Struct({ repo: Schema.String }),
});

const Ping = Tool.make("ping", { success: Schema.String });
const Tools = Toolkit.make(Ping);

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "event-unregistered",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
