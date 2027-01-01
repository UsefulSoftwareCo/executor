# A complete app to start from

A table, three tools for agents and a page for people, over the same data. It
typechecks, its test passes, and it deploys as it is. Copy it, then change the
table, the names and the fields. Keep the rest: the versions, `tsconfig.json`,
how the server is mounted and how the page is started. An app without a page
leaves out `ui/`, `PageApi`, and in `api.ts` everything but the shapes.

In an `execute` program you can take the files as data instead of writing them
out again. This deploys the app with another title on its page:

```js
const { examples } = await tools.executor.framework.describe({
  query: { symbol: "apps.Session.current", version: "2.0.0-next.5" },
});
const files = examples[0].files.map((file) =>
  file.path === "ui/index.html"
    ? { ...file, content: file.content.replace("<title>Tasks", "<title>Errands") }
    : file,
);
return await tools.executor.apps.deploy({ body: { owner: "local", name: "Errands", files } });
```

On a hosted Executor `describe` also takes `path: { organization }`, and the
deploy takes its input as [deploy.md](deploy.md) says.

## The server

`package.json`:

<!-- sample: ../../template/package.json -->

```json
{
  "name": "tasks",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@effect/atom-react": "4.1.6",
    "apps": "2.0.0-next.5",
    "effect": "4.1.6",
    "react": "19.2.0",
    "react-dom": "19.2.0"
  },
  "devDependencies": {
    "@effect/sql-sqlite-node": "4.1.6",
    "@effect/vitest": "4.1.6",
    "@types/node": "26.6.1",
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.3",
    "typescript": "7.0.2",
    "vitest": "5.0.1"
  }
}
```

<!-- /sample -->

`tsconfig.json`:

<!-- sample: ../../template/tsconfig.json -->

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "noUncheckedIndexedAccess": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["node"],
    "jsx": "react-jsx"
  },
  "include": ["*.ts", "migrations", "ui/src"],
  "exclude": ["ui/vite.config.ts", "ui/dist"]
}
```

<!-- /sample -->

`migrations/0001_create_tasks.sql`:

<!-- sample: ../../template/migrations/0001_create_tasks.sql -->

```sql
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
```

<!-- /sample -->

`api.ts`:

<!-- sample: ../../template/api.ts -->

```ts
/** What the server and the page share: a task's shape, and the page's HTTP API. */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/http-api";

export const Task = Schema.Struct({
  id: Schema.Finite,
  title: Schema.String,
  done: Schema.Boolean,
});
export type Task = typeof Task.Type;

export const NewTask = Schema.Struct({ title: Schema.String.check(Schema.isMinLength(1)) });

export class TasksGroup extends HttpApiGroup.make("tasks").add(
  HttpApiEndpoint.get("list", "/api/tasks", { success: Schema.Array(Task) }),
  HttpApiEndpoint.post("add", "/api/tasks", { payload: NewTask, success: Task }),
  HttpApiEndpoint.patch("setDone", "/api/tasks/:id", {
    params: { id: Schema.NumberFromString },
    payload: Schema.Struct({ done: Schema.Boolean }),
    success: Task,
    error: [HttpApiError.NotFound],
  }),
) {}

export class Api extends HttpApi.make("tasks").add(TasksGroup) {}
```

<!-- /sample -->

`index.ts`:

<!-- sample: ../../template/index.ts -->

```ts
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
```

<!-- /sample -->

## The page

`ui/index.html`:

<!-- sample: ../../template/ui/index.html -->

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Tasks</title>
    <!-- Asks for the first data together with the scripts, not after them. -->
    <link rel="preload" href="/api/tasks" as="fetch" crossorigin />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

<!-- /sample -->

`ui/src/main.tsx`:

<!-- sample: ../../template/ui/src/main.tsx -->

```tsx
import "apps/theme.css";
import "./page.css";
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { client } from "apps/page";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { Api } from "../../api.ts";

const tasks = client(Api);
// The list refreshes by itself when anyone, an agent included, writes to the app's tables.
const listAtom = tasks.query("tasks", "list", {});
const addAtom = tasks.mutation("tasks", "add");
const setDoneAtom = tasks.mutation("tasks", "setDone");

function TaskList() {
  const current = useAtomValue(listAtom);
  const setDone = useAtomSet(setDoneAtom);
  const changed = useAtomValue(setDoneAtom);
  const failed = AsyncResult.isFailure(current);
  // The last answer, kept while the list refreshes and when a refresh fails.
  const rows = Option.getOrUndefined(AsyncResult.value(current));
  if (rows === undefined)
    return failed ? (
      <p role="alert">The tasks could not be loaded. Reload the page to try again.</p>
    ) : (
      <ul className="waiting" aria-busy="true" aria-label="Loading the tasks">
        <li />
        <li />
        <li />
      </ul>
    );
  return (
    <>
      {rows.length === 0 ? (
        <p>No tasks yet. Add the first one.</p>
      ) : (
        <ul>
          {rows.map((task) => (
            <li key={task.id}>
              <label>
                <input
                  type="checkbox"
                  checked={task.done}
                  disabled={changed.waiting}
                  onChange={() =>
                    setDone({ params: { id: task.id }, payload: { done: !task.done } })
                  }
                />
                {task.title}
              </label>
            </li>
          ))}
        </ul>
      )}
      {AsyncResult.isFailure(changed) && !changed.waiting && (
        <p role="alert">The task was not changed. Try again.</p>
      )}
      {failed && <p role="alert">These tasks may be out of date: they could not be refreshed.</p>}
    </>
  );
}

function AddTask() {
  const add = useAtomSet(addAtom, { mode: "promiseExit" });
  const added = useAtomValue(addAtom);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const title = String(new FormData(form).get("title")).trim();
    // Typed text is cleared only once it is saved.
    if (title !== "" && Exit.isSuccess(await add({ payload: { title } }))) form.reset();
  };
  return (
    <form onSubmit={submit}>
      <input name="title" aria-label="New task" placeholder="New task" required />
      <button type="submit" disabled={added.waiting}>
        Add
      </button>
      {AsyncResult.isFailure(added) && !added.waiting && (
        <p role="alert">The task was not added. Try again.</p>
      )}
    </form>
  );
}

const root = document.getElementById("root");
if (root !== null)
  createRoot(root).render(
    <RegistryProvider>
      <main>
        <h1>Tasks</h1>
        <AddTask />
        <TaskList />
      </main>
    </RegistryProvider>,
  );
```

<!-- /sample -->

`ui/src/page.css`:

<!-- sample: ../../template/ui/src/page.css -->

```css
/* Executor's look, from the variables of apps/theme.css: they follow light and dark by themselves. */
:root {
  background: var(--executor-background);
  color: var(--executor-foreground);
  font-family: var(--executor-font-sans);
}

main {
  max-width: 40rem;
  margin: 0 auto;
  padding: 2rem 1rem;
}

form {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

input,
button {
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--executor-border);
  border-radius: var(--executor-radius-md);
  background: transparent;
  color: inherit;
  font: inherit;
}

form input {
  flex: 1;
  min-width: 0;
}

button {
  background: var(--executor-primary);
  color: var(--executor-primary-foreground);
}

ul {
  padding: 0;
  list-style: none;
}

/* A waiting row is as tall as a real one, so nothing jumps when the rows arrive. */
li {
  min-height: 1.5rem;
  padding: 0.625rem 0;
  border-bottom: 1px solid var(--executor-border);
  line-height: 1.5rem;
  overflow-wrap: anywhere;
}

li label {
  display: flex;
  gap: 0.75rem;
}

/* Only a slow answer shows them: a quick one would make them flash. */
.waiting {
  animation: waiting 0s 0.3s both;
}

.waiting li::before {
  content: "";
  display: inline-block;
  width: 60%;
  height: 0.75rem;
  border-radius: var(--executor-radius-sm);
  background: var(--executor-hover);
}

@keyframes waiting {
  from {
    visibility: hidden;
  }
}

[role="alert"] {
  flex-basis: 100%;
  color: var(--executor-destructive);
}
```

<!-- /sample -->
