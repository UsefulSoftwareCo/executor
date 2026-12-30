import { McpServer } from "apps";
import { Effect, Layer } from "effect";
import { McpProtocol, McpSchema } from "effect/ai";

const down = (what: string) =>
  Effect.fail(
    new McpSchema.McpErrorBase({
      code: McpSchema.INTERNAL_ERROR_CODE,
      message: `The ${what} is down`,
      data: { reason: "remote-failed", kind: "unavailable", prefix: what },
    }),
  );

const Healthy = McpServer.skillCatalog({
  list: Effect.succeed([
    {
      uri: "skill://refunds/SKILL.md",
      files: {
        "SKILL.md": "---\nname: refunds\ndescription: Process refunds\n---\n\nRefund it.\n",
      },
    },
  ]),
  read: () => Effect.succeed(undefined),
});

const Offline = McpServer.skillCatalog({
  list: down("offline skills"),
  read: () => Effect.succeed(undefined),
});

const HealthyNotes = McpServer.resourceCatalog({
  name: "notes",
  list: Effect.succeed([
    new McpSchema.Resource({ uri: "memo://notes/1", name: "First note", mimeType: "text/plain" }),
  ]),
  templates: Effect.succeed([
    new McpSchema.ResourceTemplate({ uriTemplate: "memo://notes/{id}", name: "A note" }),
  ]),
  read: () => Effect.succeed(undefined),
});

const OfflineNotes = McpServer.resourceCatalog({
  name: "offline",
  list: down("offline notes"),
  templates: down("offline notes"),
  read: () => Effect.succeed(undefined),
});

export const app = Layer.mergeAll(Healthy, Offline, HealthyNotes, OfflineNotes).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "failing-sibling",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
