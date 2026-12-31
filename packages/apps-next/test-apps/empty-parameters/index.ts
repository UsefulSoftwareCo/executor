/** An app whose tools take no input, written with an empty struct and by leaving `parameters` out. */
import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";

const Count = Tool.make("count_items", {
  description: "Counts the saved items",
  parameters: Schema.Struct({}),
  success: Schema.Finite,
}).annotate(Tool.Readonly, true);
const Newest = Tool.make("newest_item", {
  description: "Names the newest item",
  success: Schema.String,
}).annotate(Tool.Readonly, true);
const Rename = Tool.make("rename_item", {
  description: "Renames the newest item",
  parameters: Schema.Struct({ name: Schema.String }),
  success: Schema.String,
});
const Items = Toolkit.make(Count, Newest, Rename);

const Clear = Tool.make("clear_items", {
  description: "Removes every item",
  parameters: Schema.Struct({}),
  success: Schema.Finite,
}).annotate(Tool.Destructive, true);
const Clearing = Toolkit.make(Clear);

export const app = Layer.mergeAll(
  McpServer.toolkit(Items).pipe(
    Layer.provide(
      Items.toLayer({
        count_items: (input) => Effect.succeed(2 + Object.keys(input).length),
        newest_item: () => Effect.succeed("milk"),
        rename_item: ({ name }) => Effect.succeed(name),
      }),
    ),
  ),
  Layer.effectDiscard(McpServer.registerToolkit(Clearing)).pipe(
    Layer.provide(Clearing.toLayer({ clear_items: () => Effect.succeed(0) })),
  ),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "items",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
