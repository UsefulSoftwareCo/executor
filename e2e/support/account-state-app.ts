export const accountStateApp = (name: string) => [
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
    content: `import { Accounts, Provider, Session } from "apps"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/http-api"

const Key = Provider.apiKey({ name: "Probe key service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

const mine = Effect.flatMap(Session.current, (session) => accounts.user.key.of(session.user.id))

const plain = Effect.gen(function* () {
  const account = yield* mine
  yield* account.accessToken
  return HttpServerResponse.jsonUnsafe({ ok: true })
}).pipe(
  Effect.catch((error: any) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        { ok: false, error: String(error._tag) },
        { status: error._tag === "AccountUnavailable" ? 503 : 401 }
      )
    )
  )
)

const reject = Effect.gen(function* () {
  const account = yield* mine
  yield* account.reportRejected(yield* account.accessToken)
  return HttpServerResponse.jsonUnsafe({ rejected: true })
}).pipe(
  Effect.catch((error: any) =>
    Effect.succeed(HttpServerResponse.jsonUnsafe({ rejected: false, error: String(error._tag) }, { status: 409 }))
  )
)

class Probe extends HttpApiGroup.make("probe").add(
  HttpApiEndpoint.get("token", "/api/token", {
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: [HttpApiError.Unauthorized, HttpApiError.ServiceUnavailable]
  }),
  HttpApiEndpoint.get("unionToken", "/api/union-token", {
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: Schema.Union([HttpApiError.Unauthorized, HttpApiError.ServiceUnavailable])
  })
) {}
class Api extends HttpApi.make("probe").add(Probe) {}

const token = Effect.gen(function* () {
  const account = yield* mine
  yield* account.accessToken
  return { ok: true }
}).pipe(
  Effect.catchTags({
    NoSession: () => Effect.fail(new HttpApiError.Unauthorized()),
    NotLinked: () => Effect.fail(new HttpApiError.Unauthorized()),
    NeedsReconnection: () => Effect.fail(new HttpApiError.Unauthorized()),
    AccountUnavailable: () => Effect.fail(new HttpApiError.ServiceUnavailable())
  } as any)
) as any

const ProbeHandlers = HttpApiBuilder.group(Api, "probe", (handlers) =>
  handlers.handle("token", () => token).handle("unionToken", () => token)
)

export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/plain", plain),
  HttpRouter.add("POST", "/reject", reject),
  HttpApiBuilder.layer(Api).pipe(Layer.provide(ProbeHandlers))
)
`,
  },
];

export const failingLinkHookApp = (name: string) => [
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
    content: `import { Access, Accounts, Provider } from "apps"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({ name: "Hook probe service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })
export const access = Access.declare({ public: ["/allow"] })

const table = Effect.flatMap(SqlClient.SqlClient, (sql) => sql\`CREATE TABLE IF NOT EXISTS allowed (at INTEGER)\`)

export const hooks = Accounts.hooks(accounts, {
  onLink: () =>
    Effect.gen(function* () {
      yield* table
      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql\`SELECT at FROM allowed\`
      if (rows.length === 0) return yield* Effect.fail(new Error("The probe's set-up is not allowed yet"))
    })
})

const allow = Effect.gen(function* () {
  yield* table
  const sql = yield* SqlClient.SqlClient
  yield* sql\`INSERT INTO allowed VALUES (\${Date.now()})\`
  return HttpServerResponse.jsonUnsafe({ allowed: true })
}).pipe(Effect.orDie)

export const app = Layer.mergeAll(HttpRouter.add("POST", "/allow", allow))
`,
  },
];

export const unlinkHookProbeApp = (name: string) => [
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
    content: `import { Access, Accounts, Provider } from "apps"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({ name: "Unlink probe service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })
export const access = Access.declare({ public: ["/hooks"] })

const table = Effect.flatMap(SqlClient.SqlClient, (sql) => sql\`CREATE TABLE IF NOT EXISTS hook_calls (id TEXT, hook TEXT, cause TEXT, token TEXT, at INTEGER)\`)

const record = (hook: string) => (event: Accounts.HookEvent) =>
  Effect.gen(function* () {
    yield* table
    const sql = yield* SqlClient.SqlClient
    const token = yield* event.account.credential.pipe(
      Effect.map((credential) => Redacted.value(credential.token).length > 0 ? "works" : "empty"),
      Effect.catch((error: any) => Effect.succeed("error:" + String(error._tag)))
    )
    yield* sql\`INSERT INTO hook_calls VALUES (\${event.id}, \${hook}, \${event.cause}, \${token}, \${Date.now()})\`
  })

export const hooks = Accounts.hooks(accounts, { onLink: record("link"), onUnlink: record("unlink") })

const calls = Effect.gen(function* () {
  yield* table
  const sql = yield* SqlClient.SqlClient
  return HttpServerResponse.jsonUnsafe({ calls: yield* sql\`SELECT id, hook, cause, token, at FROM hook_calls ORDER BY at\` })
}).pipe(Effect.orDie)

export const app = Layer.mergeAll(HttpRouter.add("GET", "/hooks", calls))
`,
  },
];
