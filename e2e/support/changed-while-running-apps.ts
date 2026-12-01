const packageJson = (name: string) => ({
  path: "package.json",
  content: JSON.stringify(
    {
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    },
    null,
    2,
  ),
});

export const changeCases = [
  "add-after",
  "add-before",
  "rename-passed",
  "reorder-passed",
  "sleep-longer",
  "sleep-shorter",
] as const;
export type ChangeCase = (typeof changeCases)[number];

export const firstSleepMs = 25_000;
export const longerSleepMs = 40_000;
export const shorterSleepMs = 2_000;

const steps = (version: 1 | 2): Record<ChangeCase, ReadonlyArray<string>> =>
  version === 1
    ? {
        "add-after": ["a", `sleep:${firstSleepMs}`, "b"],
        "add-before": ["a", `sleep:${firstSleepMs}`, "b"],
        "rename-passed": ["a", `sleep:${firstSleepMs}`, "b"],
        "reorder-passed": ["a", "c", `sleep:${firstSleepMs}`, "b"],
        "sleep-longer": ["a", `sleep:${firstSleepMs}`, "b"],
        "sleep-shorter": ["a", `sleep:${firstSleepMs}`, "b"],
      }
    : {
        "add-after": ["a", `sleep:${firstSleepMs}`, "b", "x"],
        "add-before": ["x", "a", `sleep:${firstSleepMs}`, "b"],
        "rename-passed": ["a-renamed", `sleep:${firstSleepMs}`, "b"],
        "reorder-passed": ["c", "a", `sleep:${firstSleepMs}`, "b"],
        "sleep-longer": ["a", `sleep:${longerSleepMs}`, "b"],
        "sleep-shorter": ["a", `sleep:${shorterSleepMs}`, "b"],
      };

export const changedWorkflowApp = (version: 1 | 2) => [
  {
    path: "index.ts",
    content: `import { Duration, Effect, Exit, Layer, Option, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";
import { Activity, DurableClock, Workflow, WorkflowEngine } from "effect/workflow";

const VERSION = ${version};
const STEPS: Record<string, ReadonlyArray<string>> = ${JSON.stringify(steps(version))};

const Ladder = Workflow.make("Ladder", {
  payload: { change: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ change }) => change,
});

const LadderLive = Ladder.toLayer(({ change }) =>
  Effect.gen(function* () {
    const done: Array<string> = [];
    for (const step of STEPS[change] ?? []) {
      if (step.startsWith("sleep:")) {
        yield* DurableClock.sleep({ name: "hold", duration: Duration.millis(Number(step.slice(6))) });
        continue;
      }
      done.push(
        yield* Activity.make({
          name: step,
          success: Schema.String,
          execute: Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql\`INSERT INTO marks (change, step, version, at) VALUES (\${change}, \${step}, \${VERSION}, \${Date.now()})\`;
            return step + "@v" + VERSION;
          }).pipe(Effect.orDie),
        }),
      );
    }
    return done.join(",");
  }),
);

const Mark = Schema.Struct({ change: Schema.String, step: Schema.String, version: Schema.Finite, at: Schema.Finite });

const Tools = Toolkit.make(
  Tool.make("start", {
    parameters: Schema.Struct({ change: Schema.String }),
    success: Schema.String,
    dependencies: [WorkflowEngine.WorkflowEngine],
  }),
  Tool.make("state", {
    parameters: Schema.Struct({ change: Schema.String }),
    success: Schema.Struct({ state: Schema.String, value: Schema.NullOr(Schema.String) }),
    dependencies: [WorkflowEngine.WorkflowEngine],
  }).annotate(Tool.Readonly, true),
  Tool.make("marks", {
    success: Schema.Array(Mark),
    dependencies: [SqlClient.SqlClient],
  }).annotate(Tool.Readonly, true),
);

const ToolsLive = Tools.toLayer({
  start: ({ change }) => Effect.as(Ladder.execute({ change }, { discard: true }), "started"),
  state: ({ change }) =>
    Effect.gen(function* () {
      const result = yield* Ladder.poll(yield* Ladder.executionId({ change }));
      if (Option.isNone(result)) return { state: "not started", value: null };
      if (result.value._tag === "Suspended") return { state: "suspended", value: null };
      return Exit.isSuccess(result.value.exit)
        ? { state: "completed", value: result.value.exit.value }
        : { state: "failed", value: String(result.value.exit.cause) };
    }),
  marks: () =>
    Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
      sql\`SELECT change, step, version, at FROM marks ORDER BY at\`,
    ).pipe(Effect.orDie, Effect.map((rows) => rows as never)),
});

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "changed-workflow",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp, LadderLive);
`,
  },
  {
    path: "migrations/0001_marks.sql",
    content:
      "CREATE TABLE marks (change TEXT NOT NULL, step TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL);\n",
  },
  packageJson("changed-workflow"),
];

export const migratedApp = (version: 1 | 2) => [
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

const Tools = Toolkit.make(
  Tool.make("add", {
    parameters: Schema.Struct({ label: Schema.String }),
    success: Schema.String,
    dependencies: [SqlClient.SqlClient],
  }),
  Tool.make("list", {
    success: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    dependencies: [SqlClient.SqlClient],
  }).annotate(Tool.Readonly, true),
  Tool.make("schema", {
    success: Schema.Struct({
      tables: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      migrations: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    }),
    dependencies: [SqlClient.SqlClient],
  }).annotate(Tool.Readonly, true),
);

const failed = (error: unknown) => Effect.die(new Error(String((error as { message?: string })?.message ?? error)));

const ToolsLive = Tools.toLayer({
  add: ({ label }) =>
    Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
      ${
        version === 1
          ? "sql`INSERT INTO items (name) VALUES (${label})`"
          : "sql`INSERT INTO items (title, tag) VALUES (${label}, 'v2')`"
      },
    ).pipe(Effect.catch(failed), Effect.as("added v${version}")),
  list: () =>
    Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
      ${version === 1 ? "sql`SELECT id, name FROM items ORDER BY id`" : "sql`SELECT id, title, tag FROM items ORDER BY id`"},
    ).pipe(Effect.catch(failed), Effect.map((rows) => rows as never)),
  schema: () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tables = yield* sql\`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('items', 'tags') ORDER BY name\`;
      const migrations = yield* sql\`SELECT * FROM apps_migrations ORDER BY migration_id\`;
      return { tables, migrations } as never;
    }).pipe(Effect.catch(failed)),
});

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "migrated",
      version: "${version}.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
  },
  {
    path: "migrations/0001_items.sql",
    content: "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);\n",
  },
  ...(version === 2
    ? [
        {
          path: "migrations/0002_tags.sql",
          content:
            "ALTER TABLE items ADD COLUMN tag TEXT NOT NULL DEFAULT 'none';\nCREATE TABLE tags (name TEXT NOT NULL);\n",
        },
        {
          path: "migrations/0003_title.sql",
          content: "ALTER TABLE items RENAME COLUMN name TO title;\n",
        },
      ]
    : []),
  packageJson("migrated"),
];
