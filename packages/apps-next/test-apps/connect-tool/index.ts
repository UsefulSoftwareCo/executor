import { Accounts, McpServer, Provider } from "apps";
import { Effect, Layer } from "effect";
import { McpProtocol, McpSchema } from "effect/ai";

export const accounts = Accounts.declare({
  user: {
    tracker: Provider.apiKey({
      name: "Tracker",
      label: "Tracker key",
      hosts: ["tracker.example.test"],
    }),
    calendar: Provider.apiKey({
      name: "Calendar",
      label: "Calendar key",
      hosts: ["calendar.example.test"],
    }),
  },
});

const tool = (name: string) =>
  new McpSchema.Tool({
    name,
    description: `The ${name} tool`,
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
  });

const answer = (text: string) =>
  McpSchema.CallToolResult.make({ content: [McpSchema.TextContent.make({ type: "text", text })] });

export const trackerTools = McpServer.toolCatalog({
  list: Effect.map(Accounts.callerUnlinked, (unlinked) =>
    unlinked.some((account) => account.name === "tracker") ? [] : [tool("tracker_issues")],
  ),
  call: (name) =>
    Effect.succeed(name === "tracker_issues" ? answer("the tracker's issues") : undefined),
});

export const ownTools = McpServer.toolCatalog({
  list: Effect.succeed([tool("ping")]),
  call: (name) => Effect.succeed(name === "ping" ? answer("pong") : undefined),
});

export const Mcp = Layer.mergeAll(trackerTools, ownTools).pipe(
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
