import { McpServer } from "apps";
import { GraphQl } from "apps/graphql";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";

const Ping = Tool.make("ping", { description: "Answers pong", success: Schema.String });
const Tools = Toolkit.make(Ping);

export const app = Layer.mergeAll(
  GraphQl.tools({ prefix: "api", description: "An API.", url: "https://api.example.test/graphql" }),
  McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  ),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "plain",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
