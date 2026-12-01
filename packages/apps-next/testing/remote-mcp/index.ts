import { McpServer, RemoteMcp } from "apps";
import { Config, Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { CheckTools, CheckToolsLive } from "./checks.ts";
import { calendarHttp, trackerHttp } from "./clients.ts";
import { Me } from "./me.ts";
import { NotesTools, NotesToolsLive } from "./notes.ts";

const Remote = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* Config.String("upstream_url");
    return Layer.mergeAll(
      RemoteMcp.proxy({ prefix: "tracker", url, http: trackerHttp }),
      RemoteMcp.proxy({ prefix: "calendar", url, http: calendarHttp }),
    );
  }),
);

export const Mcp = Layer.mergeAll(
  McpServer.toolkit(NotesTools).pipe(Layer.provide(NotesToolsLive)),
  McpServer.toolkit(CheckTools).pipe(Layer.provide(CheckToolsLive)),
  Me,
  Remote,
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "work-tools",
      version: "1.0.0",
      instructions: "Work tools for the team.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
