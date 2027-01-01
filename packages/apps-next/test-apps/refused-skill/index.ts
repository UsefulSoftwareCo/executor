/** An app that registers skills its MCP server refuses, beside one it takes and a skill catalog. */
import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";

const Greet = Tool.make("greet", {
  description: "Greets the caller",
  parameters: Schema.Struct({ name: Schema.String }),
  success: Schema.String,
}).annotate(Tool.Readonly, true);
const Greeter = Toolkit.make(Greet);

const text = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nHello.\n`;
const skill = (directory: string, content: string) =>
  McpServer.skill({ uri: `skill://${directory}/SKILL.md`, files: { "SKILL.md": content } });

const server = McpServer.layerHttpRequestScoped({
  name: "greeter",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});
const greeter = McpServer.toolkit(Greeter).pipe(
  Layer.provide(Greeter.toLayer({ greet: ({ name }) => Effect.succeed(`hello ${name}`) })),
);

export const app = Layer.mergeAll(
  greeter,
  skill("plain", "No header."),
  skill("good", text("good", "Works.")),
  skill("other", text("another", "Reads.")),
  skill("good", text("good", "Comes twice.")),
  McpServer.skill({ files: { "SKILL.md": text("lost", "Has no address.") } } as never),
).pipe(Layer.provide(server));

/** Its only registered skill is refused; its skills come from a catalog that is empty for now. */
export const withCatalog = Layer.mergeAll(
  greeter,
  skill("plain", "No header."),
  McpServer.skillCatalog({
    list: Effect.succeed([]),
    read: () => Effect.succeed(undefined),
  }),
).pipe(Layer.provide(server));
