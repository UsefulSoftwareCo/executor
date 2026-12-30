import "apps/theme.css";
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Accounts, client, session } from "apps/page";
import { Atom, AsyncResult } from "effect/reactivity";
import { type FormEvent, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Api } from "../../api.ts";
import type { Attachment, Conversation, Message } from "../../cache.ts";

const dms = client(Api);
const conversations = dms.query("messages", "conversations", {});
const threadOf = Atom.family((id: string) => dms.query("messages", "thread", { params: { id } }));
const send = dms.mutation("messages", "send");
const arrival = dms.query("messages", "arrival", {});

const column = { display: "flex", flexDirection: "column", gap: 8 } as const;

function AttachmentView({ attachment }: { readonly attachment: Attachment }) {
  if (!attachment.stored)
    return <span data-testid="attachment-pending">attachment downloading…</span>;
  return attachment.type === "video" ? (
    <video data-testid="attachment" src={attachment.path} controls width={240} />
  ) : (
    <img data-testid="attachment" src={attachment.path} alt="attachment" width={240} />
  );
}

function Thread({ conversation }: { readonly conversation: Conversation }) {
  const messages = useAtomValue(threadOf(conversation.conversation_id));
  const save = useAtomSet(send);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get("text") ?? "").trim();
    if (text === "" || conversation.participant_id === null) return;
    save({ payload: { participant_id: conversation.participant_id, text } });
    form.reset();
  };
  return (
    <section style={{ ...column, flex: 1 }}>
      <ol data-testid="thread" style={{ ...column, listStyle: "none", padding: 0 }}>
        {AsyncResult.isSuccess(messages) &&
          messages.value.map((message: Message) => (
            <li
              key={message.id}
              data-testid="message"
              data-from={message.sender_id === conversation.participant_id ? "them" : "me"}
              style={{
                alignSelf:
                  message.sender_id === conversation.participant_id ? "flex-start" : "flex-end",
                background: "var(--executor-surface)",
                border: "1px solid var(--executor-border)",
                borderRadius: 8,
                padding: "6px 10px",
                maxWidth: "70%",
              }}
            >
              {message.text}
              {message.attachments.map((attachment) => (
                <AttachmentView key={attachment.media_key} attachment={attachment} />
              ))}
            </li>
          ))}
      </ol>
      <form onSubmit={submit} style={{ display: "flex", gap: 8 }}>
        <input name="text" placeholder="Message" aria-label="Message" style={{ flex: 1 }} />
        <button type="submit">Send</button>
      </form>
    </section>
  );
}

function ArrivalLine() {
  const how = useAtomValue(arrival);
  if (!AsyncResult.isSuccess(how)) return null;
  const text =
    how.value.mode === "webhook"
      ? "New messages arrive as X sends them."
      : how.value.mode === "polling"
        ? `New messages are read from X every minute: ${how.value.reason ?? ""}`
        : how.value.mode === "waiting"
          ? `X is not sending new messages yet. ${how.value.reason ?? ""}`
          : "Link your X account to see your messages.";
  return (
    <p data-testid="arrival" data-mode={how.value.mode} style={{ color: "var(--executor-muted)" }}>
      {text}
    </p>
  );
}

function Inbox() {
  const me = useAtomValue(session);
  const list = useAtomValue(conversations);
  const [open, setOpen] = useState<string | null>(null);
  if (AsyncResult.isFailure(list)) {
    return (
      <p role="alert">
        Could not load your messages. <a href={Accounts.linkUrl("x", "/")}>Link your X account</a>
      </p>
    );
  }
  const items = AsyncResult.isSuccess(list) ? list.value : [];
  const current = items.find((item) => item.conversation_id === open) ?? items[0];
  return (
    <main style={{ fontFamily: "var(--executor-font-sans)", display: "flex", gap: 24, margin: 24 }}>
      <nav style={{ ...column, width: 260 }}>
        <header style={{ color: "var(--executor-muted)" }} data-testid="who">
          {AsyncResult.isSuccess(me) ? (me.value.user.name ?? me.value.user.id) : "…"}
        </header>
        <ArrivalLine />
        <ul data-testid="conversations" style={{ ...column, listStyle: "none", padding: 0 }}>
          {items.map((item) => (
            <li key={item.conversation_id}>
              <button
                type="button"
                data-testid="conversation"
                aria-pressed={item === current}
                onClick={() => setOpen(item.conversation_id)}
                style={{ width: "100%", textAlign: "left" }}
              >
                <strong>{item.participant_id ?? item.conversation_id}</strong>
                <div style={{ color: "var(--executor-muted)" }}>{item.last_text}</div>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {current === undefined ? <p>No messages yet.</p> : <Thread conversation={current} />}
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
