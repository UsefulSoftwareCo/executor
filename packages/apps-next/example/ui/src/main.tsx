/**
 * The notes page. It knows who is signed in through `apps/page`, calls the
 * app's own API through a client typed from `../../api.ts`, and refreshes
 * when the app's data changes (another tab, an agent's tool call, the
 * reminder workflow) with no code here.
 */
import "apps/theme.css";
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { client, session } from "apps/page";
import { AsyncResult } from "effect/reactivity";
import { type FormEvent, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Api } from "../../api.ts";

const notes = client(Api);
const list = notes.query("notes", "list", {});
const add = notes.mutation("notes", "add");

function Notes() {
  const me = useAtomValue(session);
  const current = useAtomValue(list);
  const save = useAtomSet(add);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get("text") ?? "").trim();
    if (text === "") return;
    save({ payload: { text } });
    form.reset();
  };

  return (
    <main
      style={{
        fontFamily: "var(--executor-font-sans)",
        maxWidth: 560,
        margin: "32px auto",
        padding: "0 16px",
      }}
    >
      <header style={{ color: "var(--executor-muted)", marginBottom: 16 }} data-testid="who">
        {AsyncResult.isSuccess(me)
          ? (me.value.user.email ?? me.value.user.name ?? me.value.user.id)
          : "…"}
      </header>
      <form onSubmit={submit} style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <input name="text" placeholder="A new note" aria-label="New note" style={{ flex: 1 }} />
        <button type="submit">Add</button>
      </form>
      {AsyncResult.isFailure(current) && <p role="alert">Could not load notes.</p>}
      <ul data-testid="notes" style={{ listStyle: "none", padding: 0 }}>
        {AsyncResult.isSuccess(current) &&
          current.value.map((note) => (
            <li
              key={note.id}
              style={{ padding: "8px 0", borderBottom: "1px solid var(--executor-border)" }}
            >
              {note.text}
            </li>
          ))}
      </ul>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RegistryProvider>
      <Notes />
    </RegistryProvider>
  </StrictMode>,
);
