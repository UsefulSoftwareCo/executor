import { Accounts, Session } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { WorkflowEngine } from "effect/workflow";
import { accounts } from "./accounts.ts";
import * as Gmail from "./gmail.ts";
import * as Hold from "./hold.ts";
import * as Notes from "./notes.ts";
import { settings } from "./settings.ts";
import { pushAddress } from "./webhook.ts";
import { SqlClient } from "effect/sql";

export const MailFailure = Schema.Union([
  Session.NoSession,
  Accounts.NotLinked,
  Accounts.NeedsReconnection,
  Accounts.AccountUnavailable,
  Gmail.GmailFailed,
]);

const SearchMail = Tool.make("search_mail", {
  description:
    "Search the caller's Gmail with Gmail's own query syntax (from:, subject:, label:, is:unread, free text)",
  parameters: Schema.Struct({
    query: Schema.String,
    max: Schema.optionalKey(Schema.Finite),
  }),
  success: Schema.Array(Gmail.Message),
  failure: MailFailure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

const ReadMail = Tool.make("read_mail", {
  description: "Read one message from the caller's Gmail, with its plain-text body",
  parameters: Schema.Struct({ id: Schema.String }),
  success: Gmail.FullMessage,
  failure: MailFailure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

const ListLabels = Tool.make("list_labels", {
  description: "List the labels in the caller's Gmail",
  success: Schema.Array(Gmail.Label),
  failure: MailFailure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

const LabelMail = Tool.make("label_mail", {
  description:
    "Add or remove labels on a message by label id (remove INBOX to archive, add STARRED to star)",
  parameters: Schema.Struct({
    id: Schema.String,
    add: Schema.optionalKey(Schema.Array(Schema.String)),
    remove: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  success: Gmail.Message,
  failure: MailFailure,
  dependencies: [HttpClient.HttpClient],
});

const SendMail = Tool.make("send_mail", {
  description:
    "Send a plain-text email from the caller's Gmail. It is held first (the app's SEND_HOLD setting, five minutes unless changed) and can be cancelled with cancel_send until then",
  parameters: Schema.Struct({ to: Schema.String, subject: Schema.String, body: Schema.String }),
  success: Schema.Struct({ holdId: Schema.String, sendsAt: Schema.Finite }),
  failure: Session.NoSession,
  dependencies: [WorkflowEngine.WorkflowEngine, KeyValueStore.KeyValueStore],
}).annotate(Tool.Destructive, false);

const CancelSend = Tool.make("cancel_send", {
  description:
    "Cancel a held email before it is sent; says whether it was cancelled or had already gone",
  parameters: Schema.Struct({ holdId: Schema.String }),
  success: Hold.Held,
  failure: Schema.Union([Session.NoSession, Hold.NoSuchHold]),
  dependencies: [WorkflowEngine.WorkflowEngine, KeyValueStore.KeyValueStore],
});

const HeldSends = Tool.make("held_sends", {
  description: "The caller's sent emails and where each is: held, sent, cancelled or failed",
  success: Schema.Array(Hold.Held),
  failure: Session.NoSession,
  dependencies: [WorkflowEngine.WorkflowEngine, KeyValueStore.KeyValueStore],
}).annotate(Tool.Readonly, true);

const AddNote = Tool.make("add_note", {
  description: "Keep a note on one of the caller's emails, by message id",
  parameters: Schema.Struct({ messageId: Schema.String, text: Schema.String }),
  success: Notes.Note,
  failure: MailFailure,
  dependencies: [HttpClient.HttpClient, SqlClient.SqlClient],
});

const ListNotes = Tool.make("list_notes", {
  description: "The caller's notes, on one email (messageId) or on all of them",
  parameters: Schema.Struct({ messageId: Schema.optionalKey(Schema.String) }),
  success: Schema.Array(Notes.Note),
  failure: Session.NoSession,
  dependencies: [SqlClient.SqlClient],
}).annotate(Tool.Readonly, true);

const NewsletterStatus = Tool.make("newsletter_status", {
  description:
    "How the caller's newsletters are archived: by Gmail's push (a Pub/Sub topic is set) or by checking every minute, and the address being watched",
  success: Schema.Struct({
    mode: Schema.Literals(["push", "poll"]),
    email: Schema.NullOr(Schema.String),
    watchExpiresAt: Schema.NullOr(Schema.Finite),
    archived: Schema.Finite,
  }),
  failure: Session.NoSession,
  dependencies: [SqlClient.SqlClient],
}).annotate(Tool.Readonly, true);

const PushAddress = Tool.make("push_address", {
  description:
    "The address to give the Pub/Sub push subscription for Gmail's notifications, and the audience of its signed token. The subscription must authenticate as a service account; set its name in PUBSUB_SUBSCRIPTION and the service account's email in PUBSUB_PUSH_SERVICE_ACCOUNT, or every push is refused",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

export const MailTools = Toolkit.make(
  SearchMail,
  ReadMail,
  ListLabels,
  LabelMail,
  SendMail,
  CancelSend,
  HeldSends,
  AddNote,
  ListNotes,
  NewsletterStatus,
  PushAddress,
);

const mine = accounts.user.gmail.mine;

export const MailToolsLive = MailTools.toLayer({
  search_mail: ({ query, max }) =>
    Effect.flatMap(mine, (account) => Gmail.search(account, query, max ?? 20)),
  read_mail: ({ id }) => Effect.flatMap(mine, (account) => Gmail.get(account, id)),
  list_labels: () => Effect.flatMap(mine, Gmail.labels),
  label_mail: ({ id, add, remove }) =>
    Effect.flatMap(mine, (account) =>
      Gmail.modify(account, id, { add: add ?? [], remove: remove ?? [] }),
    ),
  send_mail: (mail) =>
    Effect.flatMap(Session.current, ({ user }) =>
      Effect.map(Hold.hold(user.id, mail), ({ holdId, sendsAt }) => ({ holdId, sendsAt })),
    ),
  cancel_send: ({ holdId }) =>
    Effect.flatMap(Session.current, ({ user }) => Hold.cancel(user.id, holdId)),
  held_sends: () => Effect.flatMap(Session.current, ({ user }) => Hold.list(user.id)),
  add_note: ({ messageId, text }) =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      const message = yield* Gmail.get(yield* mine, messageId);
      return yield* Notes.add(user.id, { messageId, subject: message.subject, text });
    }),
  newsletter_status: () =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      const sql = yield* SqlClient.SqlClient;
      const topic = yield* settings.PUBSUB_TOPIC.pipe(Effect.orDie);
      const rows = yield* sql<{ email: string | null; watch_expires_at: number | null }>`
        SELECT email, watch_expires_at FROM mailboxes WHERE user_id = ${user.id}`.pipe(
        Effect.orDie,
      );
      const archived = yield* sql<{ n: number }>`
        SELECT count(*) AS n FROM triaged WHERE user_id = ${user.id} AND archived = 1`.pipe(
        Effect.orDie,
      );
      return {
        mode: topic === "" ? ("poll" as const) : ("push" as const),
        email: rows[0]?.email ?? null,
        watchExpiresAt: rows[0]?.watch_expires_at ?? null,
        archived: archived[0]?.n ?? 0,
      };
    }),
  push_address: () => pushAddress.pipe(Effect.orDie),
  list_notes: ({ messageId }) =>
    Effect.flatMap(Session.current, ({ user }) =>
      messageId === undefined ? Notes.all(user.id) : Notes.forMessage(user.id, messageId),
    ),
});
