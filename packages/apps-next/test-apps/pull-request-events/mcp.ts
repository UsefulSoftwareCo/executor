import { Layer } from "effect";
import { McpServer } from "apps";
import { McpProtocol } from "effect/ai";
import { PullRequestOpened } from "./events.ts";
import { Tools, ToolsLive } from "./tools.ts";

export const Mcp = Layer.mergeAll(
  McpServer.toolkit(Tools),
  McpServer.events(PullRequestOpened),
).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "pull-requests",
      version: "1.0.0",
      instructions:
        "Pull requests on the caller's own GitHub repository, as GitHub's webhook sends them. my_pull_requests lists what arrived.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
