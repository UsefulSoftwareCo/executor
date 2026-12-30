// #region page-client
// ui/src/main.tsx: a query, its result as it loads, and a mutation that refreshes it.
import "apps/theme.css";
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { client } from "apps/page";
import { AsyncResult } from "effect/reactivity";
import { createRoot } from "react-dom/client";
import { Api } from "./page-api.ts";

const tasks = client(Api);
const list = tasks.query("tasks", "list", {});
const add = tasks.mutation("tasks", "add");

function Tasks() {
  const current = useAtomValue(list);
  const save = useAtomSet(add);
  return (
    <main>
      <button type="button" onClick={() => save({ payload: { title: "Write the page" } })}>
        Add a task
      </button>
      {AsyncResult.isFailure(current) && <p role="alert">The tasks could not be loaded.</p>}
      {AsyncResult.isSuccess(current) && (
        <ul>
          {current.value.map((task) => (
            <li key={task.id}>{task.title}</li>
          ))}
        </ul>
      )}
    </main>
  );
}

const root = document.getElementById("root");
if (root !== null)
  createRoot(root).render(
    <RegistryProvider>
      <Tasks />
    </RegistryProvider>,
  );
// #endregion page-client
