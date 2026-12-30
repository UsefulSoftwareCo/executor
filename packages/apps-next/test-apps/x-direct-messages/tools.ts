import { Accounts, Session } from "apps";
import { Clock, Effect, FileSystem, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { WorkflowEngine } from "effect/workflow";
import { accounts } from "./accounts.ts";
import {
  Attachment,
  attachmentOf,
  Conversation,
  conversations,
  mediaFile,
  Message,
  messages,
  oneToOneConversation,
  storeEvents,
} from "./cache.ts";
import { Arrival, arrivalOf } from "./arrival.ts";
import { MediaMissing, storeMedia } from "./media.ts";
import { prime, xUserOf } from "./sync.ts";
import { send, XApiError } from "./x-api.ts";

const inlineLimit = 512 * 1024;

const failure = Schema.Union([
  Session.NoSession,
  Accounts.NotLinked,
  Accounts.NeedsReconnection,
  XApiError,
]);

const dependencies = [
  SqlClient.SqlClient,
  HttpClient.HttpClient,
  WorkflowEngine.WorkflowEngine,
  FileSystem.FileSystem,
];

export const ListConversations = Tool.make("list_conversations", {
  description:
    "The caller's X direct message conversations, newest first, from the app's own copy (no request to X).",
  success: Schema.Array(Conversation),
  failure,
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.OpenWorld, false);

export const ReadConversation = Tool.make("read_conversation", {
  description:
    "Messages of one conversation, oldest first, from the app's own copy. Attachments carry the app path that serves them.",
  parameters: Schema.Struct({
    conversation_id: Schema.String,
    limit: Schema.optionalKey(Schema.Finite),
  }),
  success: Schema.Array(Message),
  failure,
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.OpenWorld, false);

export const SendMessage = Tool.make("send_message", {
  description:
    "Send a direct message from the caller's X account to one person, by their X user id.",
  parameters: Schema.Struct({ participant_id: Schema.String, text: Schema.String }),
  success: Schema.Struct({ conversation_id: Schema.String, event_id: Schema.String }),
  failure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true);

export const GetAttachment = Tool.make("get_attachment", {
  description:
    "One attachment, from the app's own files (downloaded from X once). Small files come back inline as base64.",
  parameters: Schema.Struct({ media_key: Schema.String }),
  success: Schema.Struct({ attachment: Attachment, base64: Schema.NullOr(Schema.String) }),
  failure: Schema.Union([...failure.members, MediaMissing]),
  dependencies,
}).annotate(Tool.Readonly, true);

export const SyncStatus = Tool.make("sync_status", {
  description:
    "How new messages reach the app for the caller: by X's webhook, or by reading X every minute when X cannot reach this Executor (a host with no public https address).",
  success: Arrival,
  failure: Session.NoSession,
  dependencies,
}).annotate(Tool.Readonly, true);

export const MessageTools = Toolkit.make(
  SyncStatus,
  ListConversations,
  ReadConversation,
  SendMessage,
  GetAttachment,
);

type AccountFailure =
  | Session.NoSession
  | Accounts.NotLinked
  | Accounts.NeedsReconnection
  | XApiError;

const tagOf = (error: unknown) =>
  typeof error === "object" && error !== null
    ? (error as { readonly _tag?: unknown })._tag
    : undefined;

const declaredOnly =
  <E>(tags: ReadonlyArray<string>) =>
  (error: unknown) =>
    tags.includes(String(tagOf(error))) ? Effect.fail(error as E) : Effect.die(error);

const accountFailures = ["NoSession", "NotLinked", "NeedsReconnection", "XApiError"];

const unexpected = declaredOnly<AccountFailure>(accountFailures);

const unexpectedForAttachment = declaredOnly<AccountFailure | MediaMissing>([
  ...accountFailures,
  "MediaMissing",
]);

export const sendAs = (ownerId: string, participantId: string, text: string) =>
  Effect.gen(function* () {
    const account = yield* accounts.user.x.of(ownerId);
    const xUserId = yield* xUserOf(ownerId, account);
    const sent = yield* send(account, participantId, text);
    const now = new Date(yield* Clock.currentTimeMillis).toISOString();
    yield* storeEvents(
      ownerId,
      xUserId,
      [
        {
          id: sent.dm_event_id,
          event_type: "MessageCreate",
          text,
          sender_id: xUserId,
          dm_conversation_id:
            sent.dm_conversation_id || oneToOneConversation(xUserId, participantId),
          created_at: now,
        },
      ],
      [],
    );
    return { conversation_id: sent.dm_conversation_id, event_id: sent.dm_event_id };
  });

const primedCaller = Effect.gen(function* () {
  const { user } = yield* Session.current;
  const account = yield* accounts.user.x.of(user.id);
  yield* prime(user.id, account);
  return { ownerId: user.id, account };
});

export const MessageToolsLive = MessageTools.toLayer({
  sync_status: () =>
    Effect.flatMap(Session.current, ({ user }) => arrivalOf(user.id).pipe(Effect.orDie)),
  list_conversations: () =>
    primedCaller.pipe(
      Effect.flatMap(({ ownerId }) => conversations(ownerId)),
      Effect.catch(unexpected),
    ),
  read_conversation: ({ conversation_id, limit }) =>
    primedCaller.pipe(
      Effect.flatMap(({ ownerId }) => messages(ownerId, conversation_id, limit ?? 50)),
      Effect.catch(unexpected),
    ),
  send_message: ({ participant_id, text }) =>
    Session.current.pipe(
      Effect.flatMap(({ user }) => sendAs(user.id, participant_id, text)),
      Effect.catch(unexpected),
    ),
  get_attachment: ({ media_key }) =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      const row = yield* storeMedia(user.id, media_key);
      const fs = yield* FileSystem.FileSystem;
      const base64 =
        row.size !== null && row.size <= inlineLimit
          ? Base64.encode(yield* fs.readFile(mediaFile(user.id, media_key)))
          : null;
      return { attachment: attachmentOf(row), base64 };
    }).pipe(Effect.catch(unexpectedForAttachment)),
});
