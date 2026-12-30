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
