import "apps/theme.css";
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { client, session } from "apps/page";
import { AsyncResult } from "effect/reactivity";
import { type FormEvent, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Api } from "../../api.ts";

const notes = client(Api);
const add = notes.mutation("notes", "add");
const profile = notes.query("notes", "profile", {});

function Notes() {
  const [search, setSearch] = useState("");
  const me = useAtomValue(session);
  const about = useAtomValue(profile);
  const current = useAtomValue(
    notes.query("notes", "list", { query: search === "" ? {} : { q: search } }),
  );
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
    <main style={{ fontFamily: "system-ui", maxWidth: 560, margin: "32px auto" }}>
      <header data-testid="who">
        {AsyncResult.isSuccess(me) ? (me.value.user.name ?? me.value.user.id) : "…"}
      </header>
      <p data-testid="profile">
        {AsyncResult.isSuccess(about)
          ? `${about.value.greeting}, ${about.value.github ?? "not linked"}`
          : "…"}
      </p>
      <input
        aria-label="Search"
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <form onSubmit={submit}>
        <input name="text" aria-label="New note" />
        <button type="submit">Add</button>
      </form>
      <ul data-testid="notes">
        {AsyncResult.isSuccess(current) &&
          current.value.map((note) => <li key={note.id}>{note.text}</li>)}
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
