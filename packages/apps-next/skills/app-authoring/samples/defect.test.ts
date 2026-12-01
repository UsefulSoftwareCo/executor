import { McpServer } from "apps";
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";

const Parse = Tool.make("parse", {
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.Finite,
});
const Tools = Toolkit.make(Parse);
const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(
    Tools.toLayer({
      parse: ({ text }) =>
        Effect.gen(function* () {
          yield* Effect.logError("about to parse", text);
          return yield* Effect.die(new Error(`cannot parse ${text}`));
        }),
    }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "parser",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

// #region defect
it.effect("a tool that dies shows its defect and the app's logs", () =>
  Effect.gen(function* () {
    const parser = yield* Testing.make(app, { print: "none" });
    const call = yield* parser.callTool("parse", { text: "abc" }, { as: "u1" });
    // The agent sees only "internal server error"; the test sees why.
    expect(call.isError).toBe(true);
    expect(call.errors.join("\n")).toContain("cannot parse abc");
    expect((yield* parser.logs).map((line) => line.message)).toContain("about to parse abc");
  }).pipe(Effect.scoped),
);
// #endregion defect
