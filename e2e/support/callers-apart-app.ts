export const callersApartApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Ask, Session } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Tools = Toolkit.make(
  Tool.make("caller", { success: Schema.String, failure: Session.NoSession }).annotate(Tool.Readonly, true),
  Tool.make("slow_caller", { success: Schema.String, failure: Session.NoSession }).annotate(Tool.Readonly, true),
  Tool.make("ask", { success: Schema.String, failure: Session.NoSession }).annotate(Tool.Readonly, true),
)

const ToolsLive = Tools.toLayer({
  caller: () => Effect.map(Session.current, (session) => session.user.id),
  slow_caller: () =>
    Effect.flatMap(Effect.sleep("2 seconds"), () => Effect.map(Session.current, (session) => session.user.id)),
  ask: () =>
    Effect.gen(function* () {
      const session = yield* Session.current
      const { answer } = yield* Ask.ask({
        message: "Who is answering?",
        schema: Schema.Struct({ answer: Schema.String }),
      }).pipe(Effect.orDie)
      return session.user.id + ":" + answer
    }),
})

export const app = Layer.mergeAll(
  McpServer.toolkit(Tools).pipe(Layer.provide(ToolsLive)),
  Ask.layer,
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "callers-apart",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
)
`,
  },
];
