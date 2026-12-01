export const settingApp = (version: 1 | 2 | 3) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "setting-app",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "migrations/0001_create_items.sql",
    content: "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL);\n",
  },
  ...(version >= 2
    ? [
        {
          path: "migrations/0002_create_tags.sql",
          content:
            "CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);\n",
        },
      ]
    : []),
  ...(version >= 3
    ? [
        {
          path: "migrations/0003_create_notes.sql",
          content:
            "CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);\n",
        },
      ]
    : []),
  {
    path: "index.ts",
    content: `import { Settings } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

export const settings = Settings.declare({ GREETING: Settings.text("Greeting", { default: "hello" }) })

const Tools = Toolkit.make(
  Tool.make("greeting", { success: Schema.String }).annotate(Tool.Readonly, true),
)

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ greeting: () => Effect.orDie(settings.GREETING) })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "setting-app", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
)

export const app = Layer.mergeAll(Mcp)
`,
  },
];
