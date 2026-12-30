/**
 * A complete small app: a table, three tools for agents and a page for people. Both use the same
 * operations. The app is its `app` export: an Effect Layer.
 */
import { McpServer, Session } from "apps";
import { Clock, Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { Api, NewTask, Task } from "./api.ts";

/** A failure whose fields the agent sees: a tagged struct, not an Error (mcp.md). */
const TaskNotFound = Schema.TaggedStruct("TaskNotFound", {
  id: Schema.Finite,
  message: Schema.String,
});

type Row = { readonly id: number; readonly title: string; readonly done: number };
// SQLite has no booleans: it answers 0 or 1.
const toTask = (row: Row): Task => ({ ...row, done: row.done === 1 });

// Each member has their own tasks, so every query names the caller.
const operations = Effect.map(SqlClient.SqlClient, (sql) => ({
  list: Effect.gen(function* () {
    const { user } = yield* Session.current;
    const rows = yield* sql<Row>`
      SELECT id, title, done FROM tasks WHERE user_id = ${user.id} ORDER BY id`.pipe(Effect.orDie);
    return rows.map(toTask);
  }),
  add: (title: string) =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      const now = yield* Clock.currentTimeMillis;
      const rows = yield* sql<Row>`
        INSERT INTO tasks (user_id, title, created_at) VALUES (${user.id}, ${title}, ${now})
        RETURNING id, title, done`.pipe(Effect.orDie);
      return toTask(rows[0]!);
    }),
  setDone: (id: number, done: boolean) =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      const rows = yield* sql<Row>`
        UPDATE tasks SET done = ${done ? 1 : 0} WHERE id = ${id} AND user_id = ${user.id}
        RETURNING id, title, done`.pipe(Effect.orDie);
      const row = rows[0];
      return row === undefined
        ? yield* Effect.fail(TaskNotFound.make({ id, message: `You have no task ${id}.` }))
        : toTask(row);
    }),
}));

// For agents. A tool that takes nothing has no `parameters`; one that only reads says so.
const ListTasks = Tool.make("list_tasks", {
  description: "List the caller's tasks",
  success: Schema.Array(Task),
  failure: Session.NoSession,
}).annotate(Tool.Readonly, true);

const AddTask = Tool.make("add_task", {
  description: "Add a task to the caller's list",
  parameters: NewTask,
  success: Task,
  failure: Session.NoSession,
});

const SetDone = Tool.make("set_done", {
  description: "Mark one of the caller's tasks as done, or as not done",
  parameters: Schema.Struct({ id: Schema.Finite, done: Schema.Boolean }),
  success: Task,
  failure: Schema.Union([Session.NoSession, TaskNotFound]),
});

const Tools = Toolkit.make(ListTasks, AddTask, SetDone);

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(
    Tools.toLayer(
      Effect.map(operations, (tasks) => ({
        list_tasks: () => tasks.list,
        add_task: ({ title }) => tasks.add(title),
        set_done: ({ id, done }) => tasks.setDone(id, done),
      })),
    ),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "tasks",
      version: "1.0.0",
      instructions: "Each member keeps a list of tasks. list_tasks gives the ids set_done takes.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

// For the page. Only signed-in members reach it, so having no session is a bug, not an answer.
const PageApi = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(
    HttpApiBuilder.group(
      Api,
      "tasks",
      Effect.fn(function* (handlers) {
        const tasks = yield* operations;
        return handlers.handleAll({
          list: () => Effect.orDie(tasks.list),
          add: ({ payload }) => Effect.orDie(tasks.add(payload.title)),
          setDone: ({ params, payload }) =>
            tasks.setDone(params.id, payload.done).pipe(
              Effect.catchTags({
                TaskNotFound: () => Effect.fail(new HttpApiError.NotFound()),
                NoSession: (error) => Effect.die(error),
              }),
            ),
        });
      }),
    ),
  ),
);

export const app = Layer.mergeAll(Mcp, PageApi);
