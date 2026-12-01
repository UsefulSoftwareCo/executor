const manifest = (name: string) => ({
  path: "package.json",
  content: JSON.stringify({
    name,
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
});

const source = (
  withAccounts: boolean,
) => `import { ${withAccounts ? "Accounts, Provider, " : ""}McpServer } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"
${
  withAccounts
    ? `
const Key = Provider.apiKey({ name: "Event key service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })
`
    : ""
}
const Issue = Schema.Struct({ repo: Schema.String, number: Schema.Finite, title: Schema.String })

export const IssueOpened = McpServer.event("issue.opened", {
  description: "An issue was opened in a watched repository.",
  payload: Issue,
  filters: ["repo"],
})

const Announce = Tool.make("announce", {
  description: "Announce an issue with the given event id, for one member when named",
  parameters: Schema.Struct({ ...Issue.fields, id: Schema.String, member: Schema.optional(Schema.String) }),
  success: Schema.Struct({ announced: Schema.Boolean }),
})

class RolledBack extends Schema.TaggedError<RolledBack>()("RolledBack", {}) {}

const AnnounceRolledBack = Tool.make("announce_rolled_back", {
  description: "Announce an issue inside a transaction that then rolls back",
  parameters: Schema.Struct({ ...Issue.fields, id: Schema.String }),
  success: Schema.Struct({ announced: Schema.Boolean }),
})

const Tools = Toolkit.make(Announce, AnnounceRolledBack)

const ToolsLive = Tools.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return {
      announce: ({ id, member, ...issue }) =>
        IssueOpened.emit(issue, member === undefined ? { id } : { id, member }).pipe(
          Effect.orDie,
          Effect.as({ announced: true }),
        ),
      announce_rolled_back: ({ id, ...issue }) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql\`INSERT INTO seen (id) VALUES (\${id})\`.pipe(Effect.orDie)
              yield* IssueOpened.emit(issue, { id }).pipe(Effect.orDie)
              return yield* new RolledBack()
            }),
          )
          .pipe(
            Effect.catchTag("RolledBack", () => Effect.succeed({ announced: false })),
            Effect.catchTag("SqlError", Effect.die),
          ),
    }
  }),
)

export const app = Layer.mergeAll(McpServer.toolkit(Tools), McpServer.events(IssueOpened)).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "events",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
)
`;

const migration = {
  path: "migrations/0001_create_seen.sql",
  content: "CREATE TABLE seen (id TEXT PRIMARY KEY NOT NULL);\n",
};

export const eventAppWithAccounts = (name: string) => [
  manifest(name),
  { path: "index.ts", content: source(true) },
  migration,
];

export const eventAppWithoutAccounts = (name: string) => [
  manifest(name),
  { path: "index.ts", content: source(false) },
  migration,
];
