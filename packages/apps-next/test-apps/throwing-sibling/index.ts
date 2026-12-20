import { McpServer } from "apps";
import { Effect, Layer } from "effect";
import { McpProtocol, McpSchema } from "effect/ai";

/** What a part's listing does when it has a bug: it throws. */
const throws = Effect.sync((): never => {
  throw new RangeError("the catalog threw");
});

const Tools = McpServer.toolCatalog({
  name: "healthy",
  list: Effect.succeed([new McpSchema.Tool({ name: "ping", inputSchema: { type: "object" } })]),
  call: () => Effect.succeed(undefined),
});
const ThrowingTools = McpServer.toolCatalog({
  name: "throwing",
  list: throws,
  call: () => Effect.succeed(undefined),
});

const Prompts = McpServer.promptCatalog({
  list: Effect.succeed([new McpSchema.Prompt({ name: "greet" })]),
  get: () => Effect.succeed(undefined),
  complete: () => Effect.succeed(undefined),
});
const ThrowingPrompts = McpServer.promptCatalog({
  list: throws,
  get: () => Effect.succeed(undefined),
  complete: () => Effect.succeed(undefined),
});

const Notes = McpServer.resourceCatalog({
  name: "notes",
  list: Effect.succeed([
    new McpSchema.Resource({ uri: "memo://notes/1", name: "First note", mimeType: "text/plain" }),
  ]),
  templates: Effect.succeed([
    new McpSchema.ResourceTemplate({ uriTemplate: "memo://notes/{id}", name: "A note" }),
  ]),
  read: () => Effect.succeed(undefined),
});
const ThrowingNotes = McpServer.resourceCatalog({
  name: "throwing",
  list: throws,
  templates: throws,
  read: () => Effect.succeed(undefined),
});

const Skills = McpServer.skillCatalog({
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
const ThrowingSkills = McpServer.skillCatalog({
  list: throws,
  read: () => Effect.succeed(undefined),
});

export const app = Layer.mergeAll(
  Tools,
  ThrowingTools,
  Prompts,
  ThrowingPrompts,
  Notes,
  ThrowingNotes,
  Skills,
  ThrowingSkills,
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "throwing-sibling",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
