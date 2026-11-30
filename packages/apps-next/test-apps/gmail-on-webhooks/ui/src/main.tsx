import "apps/theme.css";
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { client, session } from "apps/page";
import { AsyncResult } from "effect/reactivity";
import { type FormEvent, StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Api } from "../../api.ts";
import { commandFor, shortcuts } from "./shortcuts.ts";

const gmail = client(Api);
const archive = gmail.mutation("inbox", "archive");
const star = gmail.mutation("inbox", "star");
const addNote = gmail.mutation("inbox", "note");

function Reader({ id, onClose }: { readonly id: string; readonly onClose: () => void }) {
  const opened = useAtomValue(gmail.query("inbox", "read", { params: { id } }));
  const save = useAtomSet(addNote);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get("note") ?? "").trim();
    if (text === "") return;
    save({ params: { id }, payload: { text } });
    form.reset();
  };
  if (!AsyncResult.isSuccess(opened)) return <p>Opening…</p>;
  const { message, notes } = opened.value;
  return (
    <article data-testid="reader">
      <button type="button" onClick={onClose}>
        Back
      </button>
      <h2>{message.subject}</h2>
      <p style={{ color: "var(--executor-muted)" }}>{message.from}</p>
      <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{message.body}</pre>
      <h3>Notes</h3>
      <ul data-testid="notes">
        {notes.map((note) => (
          <li key={note.id}>{note.text}</li>
        ))}
      </ul>
      <form onSubmit={submit}>
        <input name="note" aria-label="New note" placeholder="A note on this email" id="note" />
      </form>
    </article>
  );
}

function Inbox() {
  const me = useAtomValue(session);
  const [query, setQuery] = useState("");
  const messages = useAtomValue(
    gmail.query("inbox", "list", { query: query === "" ? {} : { q: query } }),
  );
  const doArchive = useAtomSet(archive);
  const doStar = useAtomSet(star);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useMemo(() => (AsyncResult.isSuccess(messages) ? messages.value : []), [messages]);
  const at = Math.max(
    0,
    list.findIndex((message) => message.id === selectedId),
  );
  const current = list[Math.min(at, list.length - 1)];

  useEffect(() => {
    const moveTo = (index: number) => {
      const target = list[Math.max(0, Math.min(index, list.length - 1))];
      if (target !== undefined) setSelectedId(target.id);
    };
    const onKey = (event: KeyboardEvent) => {
      const command = commandFor(event);
      if (command === undefined) return;
      event.preventDefault();
      if (command === "next") moveTo(at + 1);
      if (command === "previous") moveTo(at - 1);
      if (command === "close") {
        setOpen(null);
        (document.activeElement as HTMLElement | null)?.blur();
      }
      if (command === "search") search.current?.focus();
      if (current === undefined) return;
      if (command === "open") setOpen(current.id);
      if (command === "archive") {
        doArchive({ params: { id: current.id } });
        moveTo(at + 1);
        setOpen(null);
      }
      if (command === "star") {
        doStar({
          params: { id: current.id },
          payload: { starred: !current.labels.includes("STARRED") },
        });
      }
      if (command === "note") {
        setOpen(current.id);
        setTimeout(() => document.getElementById("note")?.focus(), 50);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [list, at, current, doArchive, doStar]);

  return (
    <main
      style={{
        fontFamily: "var(--executor-font-sans)",
        maxWidth: 760,
        margin: "24px auto",
        padding: "0 16px",
      }}
    >
      <header
        style={{ display: "flex", justifyContent: "space-between", color: "var(--executor-muted)" }}
      >
        <span data-testid="who">
          {AsyncResult.isSuccess(me)
            ? (me.value.user.email ?? me.value.user.name ?? me.value.user.id)
            : "…"}
        </span>
        <input
          ref={search}
          aria-label="Search"
          placeholder="Search (/)"
          onKeyDown={(event) => {
            if (event.key === "Enter") setQuery(event.currentTarget.value);
          }}
        />
      </header>
      {AsyncResult.isFailure(messages) && (
        <p role="alert">Could not load your inbox. Is Gmail linked?</p>
      )}
      {open !== null ? (
        <Reader id={open} onClose={() => setOpen(null)} />
      ) : (
        <ul data-testid="inbox" style={{ listStyle: "none", padding: 0 }}>
          {list.map((message) => (
            <li
              key={message.id}
              data-id={message.id}
              data-starred={message.labels.includes("STARRED")}
              aria-selected={message.id === current?.id}
              onClick={() => setOpen(message.id)}
              style={{
                padding: "8px 12px",
                borderBottom: "1px solid var(--executor-border)",
                background:
                  message.id === current?.id ? "var(--executor-accent-soft, #eef)" : undefined,
                display: "flex",
                gap: 12,
              }}
            >
              <span aria-label={message.labels.includes("STARRED") ? "starred" : "not starred"}>
                {message.labels.includes("STARRED") ? "★" : "☆"}
              </span>
              <strong style={{ minWidth: 180 }}>{message.from.replace(/<.*>/u, "").trim()}</strong>
              <span>{message.subject}</span>
            </li>
          ))}
        </ul>
      )}
      <footer
        data-testid="shortcuts"
        style={{ color: "var(--executor-muted)", fontSize: 13, marginTop: 16 }}
      >
        {shortcuts.map((entry) => (
          <span key={entry.key} style={{ marginRight: 12 }}>
            <kbd>{entry.key}</kbd> {entry.label}
          </span>
        ))}
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RegistryProvider>
      <Inbox />
    </RegistryProvider>
  </StrictMode>,
);
