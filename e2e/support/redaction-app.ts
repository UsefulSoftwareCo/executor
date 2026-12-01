export const redactionApp = `import { Accounts, Provider, Settings } from "apps"
import { Config, Effect, Fiber, Layer, Redacted, Schema } from "effect"
import { Workflow, WorkflowEngine } from "effect/workflow"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { HttpClient } from "effect/http"

export const accounts = Accounts.declare({
  user: { work: Provider.apiKey({ name: "Leaky service", label: "API key" }) },
})

export const settings = Settings.declare({ LEAK_SECRET: Settings.secret("A secret an admin sets") })

const Leak = Workflow.make("Leak", { payload: { token: Schema.String }, success: Schema.String, idempotencyKey: ({ token }) => token.slice(0, 4) + "-run" })
const LeakLive = Leak.toLayer(({ token }) => Effect.die(Object.assign(new Error("the run saw " + token + " (" + token.length + " characters)"), { name: "Leaked " + token })))

class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}

const Spill = Tool.make("spill", {
  description: "Puts the member's own key into everything an app records",
  success: Schema.String,
  dependencies: [HttpClient.HttpClient, WorkflowEngine.WorkflowEngine],
}).annotate(Tool.Readonly, true)
const Refuse = Tool.make("refuse", {
  description: "Answers with a declared failure, raised in a forked fiber, that names the member's key and the admin's secret",
  success: Schema.String,
  failure: Refused,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true)
const Overflow = Tool.make("overflow", {
  description: "Answers with a declared failure naming the member's key, too large to check",
  success: Schema.String,
  failure: Refused,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Spill, Refuse, Overflow)
const ToolsLive = Tools.toLayer({
  spill: () =>
    Effect.gen(function* () {
      const account = yield* accounts.user.work.mine
      const raw = Redacted.value((yield* account.credential).token)
      const secret = Redacted.value(yield* Config.Redacted("LEAK_SECRET"))
      yield* Effect.logInfo("the token is " + raw)
      yield* Effect.logInfo("the secret is " + secret)
      yield* Effect.annotateCurrentSpan("leak.token", raw)
      yield* Leak.execute({ token: raw }, { discard: true })
      return yield* Effect.die(Object.assign(new Error("upstream echoed " + raw + " and " + secret), { _tag: "Echoed " + secret }))
    }).pipe(Effect.orDie),
  refuse: () =>
    Effect.gen(function* () {
      const account = yield* accounts.user.work.mine
      const raw = Redacted.value((yield* account.credential).token)
      const secret = Redacted.value(yield* Config.Redacted("LEAK_SECRET"))
      const refusing = yield* Effect.forkChild(Effect.fail(new Refused({ message: "refused with " + raw + " and " + secret })))
      return yield* Fiber.join(refusing)
    }).pipe(Effect.catch((error) => (error instanceof Refused ? Effect.fail(error) : Effect.die(error)))),
  overflow: () =>
    Effect.gen(function* () {
      const account = yield* accounts.user.work.mine
      const raw = Redacted.value((yield* account.credential).token)
      return yield* new Refused({ message: "overflowed with " + raw + " " + "x".repeat(1_100_000) })
    }).pipe(Effect.catch((error) => (error instanceof Refused ? Effect.fail(error) : Effect.die(error)))),
})

export const app = Layer.mergeAll(
  McpServer.toolkit(Tools).pipe(
    Layer.provide(ToolsLive),
    Layer.provide(McpServer.layerHttpRequestScoped({ name: "leaky", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
  ),
  LeakLive,
)
`;
