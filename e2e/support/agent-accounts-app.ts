const keyCheck = `, check: (account) =>
    Effect.flatMap(account.credential, (credential) => {
      const token = Redacted.value(credential.token)
      if (token.startsWith("bad-")) return Provider.fail("unauthorized", "The service refused " + token + ".")
      if (token.startsWith("slow-")) return Provider.fail("rate_limited", "The service is busy for " + token + ".")
      return Effect.succeed({ displayName: "Agent key holder" })
    })`;

export const agentAccountsApp = (name: string, checked = false) => [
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
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"
import { HttpRouter, HttpServerResponse } from "effect/http"

const Key = Provider.apiKey({ name: "Agent key service", label: "API key", hosts: ["api.example.com"]${checked ? keyCheck : ""} })
const Shared = Provider.apiKey({ name: "Agent team service", label: "Token" })
export const accounts = Accounts.declare({ user: { key: Key }, app: { shared: Shared } })

const record = (kind: string, who: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql\`CREATE TABLE IF NOT EXISTS events (kind TEXT, who TEXT, at INTEGER)\`
    yield* sql\`INSERT INTO events VALUES (\${kind}, \${who}, \${Date.now()})\`
  })

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) => record("link", event.account.userId ?? "app"),
  onUnlink: (event) => record("unlink", event.account.userId ?? "app")
})

const Event = Schema.Struct({ kind: Schema.String, who: Schema.String, at: Schema.Number })
const Events = Tool.make("events", { success: Schema.Array(Event) }).annotate(Tool.Readonly, true)
const Mine = Tool.make("mine", { success: Schema.String }).annotate(Tool.Readonly, true)
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
const Tools = Toolkit.make(Events, Mine)
const mine = Effect.gen(function*() {
  const account = yield* accounts.user.key.mine
  const credential = yield* account.credential
  const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(Redacted.value(credential.token))))
  return hex(digest).slice(0, 16)
}).pipe(Effect.catch((error: any) => Effect.succeed("error:" + String(error._tag))))
const ToolsLive = Tools.toLayer({
  mine: () => mine,
  events: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql\`CREATE TABLE IF NOT EXISTS events (kind TEXT, who TEXT, at INTEGER)\`
      return (yield* sql\`SELECT kind, who, at FROM events ORDER BY at\`) as any
    }).pipe(Effect.orDie)
})

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: ${JSON.stringify(name)},
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

export const app = Layer.mergeAll(
  Mcp,
  HttpRouter.add("GET", "/mine", Effect.map(mine, (value) => HttpServerResponse.text(value)))
)
`,
  },
];
