export const keptClientApp = (name: string) => [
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
    content: `import { Accounts, Ask, Provider, Session, Settings } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import * as Workers from "cloudflare:workers"

const Key = Provider.apiKey({ name: "Kept client key", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })
export const settings = Settings.declare({ ZONE: Settings.text("Zone", { default: "unset" }) })

const Tools = Toolkit.make(
  Tool.make("caller", { success: Schema.String, failure: Session.NoSession }).annotate(Tool.Readonly, true),
  Tool.make("slow_caller", { success: Schema.String, failure: Session.NoSession }).annotate(Tool.Readonly, true),
  Tool.make("account", { success: Schema.String, failure: Session.NoSession }).annotate(Tool.Readonly, true),
  Tool.make("ask", { success: Schema.String, failure: Session.NoSession }).annotate(Tool.Readonly, true),
  Tool.make("abort", { success: Schema.String }).annotate(Tool.Readonly, true),
  Tool.make("zone", { success: Schema.String }).annotate(Tool.Readonly, true),
  Tool.make("slow_long", { success: Schema.String }).annotate(Tool.Readonly, true),
)

const ToolsLive = Tools.toLayer({
  caller: () => Effect.map(Session.current, (session) => session.user.id),
  slow_caller: () =>
    Effect.flatMap(Effect.sleep("2 seconds"), () => Effect.map(Session.current, (session) => session.user.id)),
  account: () =>
    Effect.gen(function* () {
      const session = yield* Session.current
      return yield* accounts.user.key.of(session.user.id).pipe(
        Effect.flatMap((account) => account.accessToken),
        Effect.map((token) => session.user.id + ":" + (Redacted.isRedacted(token) ? Redacted.value(token) : String(token))),
        Effect.catch((error: any) => Effect.succeed(session.user.id + ":" + String(error._tag))),
      )
    }),
  ask: () =>
    Effect.gen(function* () {
      const session = yield* Session.current
      const { answer } = yield* Ask.ask({
        message: "Who is answering?",
        schema: Schema.Struct({ answer: Schema.String }),
      }).pipe(Effect.orDie)
      return session.user.id + ":" + answer
    }),
  zone: () => Effect.orDie(settings.ZONE),
  abort: () =>
    Effect.flatMap(
      Effect.sync(() => Workers.abortIsolate("the kept-client probe ends its own isolate")),
      () => Effect.never,
    ),
  slow_long: () => Effect.as(Effect.sleep("20 seconds"), "done"),
})

export const app = Layer.mergeAll(
  McpServer.toolkit(Tools).pipe(Layer.provide(ToolsLive)),
  Ask.layer,
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "kept-client",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
)
`,
  },
];
