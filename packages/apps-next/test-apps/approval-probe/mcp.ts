import { Ask } from "apps";
import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { ProbeTools, ProbeToolsLive } from "./tools.ts";

export const Mcp = Layer.mergeAll(
  McpServer.toolkit(ProbeTools).pipe(Layer.provide(ProbeToolsLive)),
  Ask.layer,
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "approval-probe",
      version: "1.0.0",
      instructions:
        "Probes how Executor approves tools. read_note only reads; send_note acts; ask_first asks the person before it acts.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
