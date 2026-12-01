export const usesSource = (issuer: string, backgroundUser = "local") => `
import { Accounts, Provider } from "apps"
import { Cron, Effect, Layer, Redacted, Schema } from "effect"
import { ClusterCron } from "effect/cluster"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({
  name: "Uses key service",
  label: "API key",
  hosts: [${JSON.stringify(new URL(issuer).host)}],
  check: (account) =>
    account.http.get(${JSON.stringify(issuer)} + "/heard?hook=check&name=" + account.name).pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.as({}),
    ),
})

export const accounts = Accounts.declare({ user: { key: Key } })

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) => Effect.asVoid(event.account.accessToken),
})

const Background = ClusterCron.make({
  name: "background",
  cron: Cron.parseUnsafe("*/2 * * * * *", "UTC"),
  execute: Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql\`CREATE TABLE IF NOT EXISTS used (at INTEGER)\`
    const rows = yield* sql<{ n: number }>\`SELECT count(*) AS n FROM used\`
    if ((rows[0]?.n ?? 0) > 0) return
    const account = yield* accounts.user.key.of(${JSON.stringify(backgroundUser)})
    yield* account.accessToken
    yield* sql\`INSERT INTO used VALUES (\${Date.now()})\`
  }).pipe(Effect.ignore)
})

const UseKey = Tool.make("use_key", { success: Schema.Number })
const Tools = Toolkit.make(UseKey)

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({
    use_key: () =>
      Effect.gen(function*() {
        const account = yield* accounts.user.key.mine
        return Redacted.value(yield* account.accessToken).length
      }).pipe(Effect.orDie)
  }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "uses-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

export const app = Layer.mergeAll(Mcp, Background)
`;

export const usesManifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "uses-probe",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

export const usesOfSource = (issuer: string) => `
import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Key = Provider.apiKey({
  name: "Uses key service",
  label: "API key",
  hosts: [${JSON.stringify(new URL(issuer).host)}],
})

export const accounts = Accounts.declare({ user: { key: Key } })

const UseOf = Tool.make("use_of", {
  parameters: Schema.Struct({ userId: Schema.String }),
  success: Schema.Number,
})
const Tools = Toolkit.make(UseOf)

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({
    use_of: ({ userId }) =>
      Effect.gen(function*() {
        const account = yield* accounts.user.key.of(userId)
        return Redacted.value(yield* account.accessToken).length
      }).pipe(Effect.orDie)
  }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "uses-of-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

export const app = Layer.mergeAll(Mcp)
`;
