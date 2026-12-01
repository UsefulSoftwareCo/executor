export const versionedApp = (second: boolean) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "versions",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "migrations/0001_create_items.sql",
    content: "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL);\n",
  },
  ...(second
    ? [
        {
          path: "migrations/0002_create_tags.sql",
          content:
            "CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);\n",
        },
      ]
    : []),
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const AddItem = Tool.make("add_item", { parameters: Schema.Struct({ text: Schema.String }), success: Schema.String })
const CountItems = Tool.make("count_items", { success: Schema.Number }).annotate(Tool.Readonly, true)
${second ? 'const CountTags = Tool.make("count_tags", { success: Schema.Number }).annotate(Tool.Readonly, true)' : ""}
const Tools = Toolkit.make(AddItem, CountItems${second ? ", CountTags" : ""})

const ToolsLive = Tools.toLayer(Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    add_item: ({ text }) => sql\`INSERT INTO items (text) VALUES (\${text})\`.pipe(Effect.as("added"), Effect.orDie),
    count_items: () => sql<{ readonly n: number }>\`SELECT count(*) AS n FROM items\`.pipe(Effect.map((rows) => rows[0]?.n ?? 0), Effect.orDie),
    ${second ? "count_tags: () => sql<{ readonly n: number }>`SELECT count(*) AS n FROM tags`.pipe(Effect.map((rows) => rows[0]?.n ?? 0), Effect.orDie)," : ""}
  }
}))

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "versions", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
)

export const app = Layer.mergeAll(Mcp)
`,
  },
];
