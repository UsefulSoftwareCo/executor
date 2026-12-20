import { McpServer } from "apps";
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";

const Greet = Tool.make("greet", {
  description: "Greet someone by name",
  parameters: Schema.Struct({ name: Schema.String }),
  success: Schema.Struct({ greeting: Schema.String }),
}).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Greet);
const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(
    Tools.toLayer({ greet: ({ name }) => Effect.succeed({ greeting: `Hello, ${name}` }) }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "greeter",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

// #region listing
it.effect("lists the tools as an agent sees them, then calls one", () =>
  Effect.gen(function* () {
    const greeter = yield* Testing.make(app);
    const tools = yield* greeter.listTools({ as: "u1" });
    expect(tools.map((tool) => tool.name)).toEqual(["greet"]);
    expect(tools[0]?.annotations).toMatchObject({ readOnlyHint: true });
    const call = yield* greeter.callTool("greet", { name: "Ada" }, { as: "u1" });
    expect(call.structured).toEqual({ greeting: "Hello, Ada" });
  }).pipe(Effect.scoped),
);
// #endregion listing
