import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { type DmEvent, type Media, mediaSource } from "./x-api.ts";

export const Attachment = Schema.Struct({
  media_key: Schema.String,
  type: Schema.String,
  stored: Schema.Boolean,
  content_type: Schema.NullOr(Schema.String),
  size: Schema.NullOr(Schema.Finite),
  received: Schema.NullOr(Schema.Finite),
  fnv1a: Schema.NullOr(Schema.String),
  path: Schema.String,
});
export type Attachment = typeof Attachment.Type;

export const Message = Schema.Struct({
  id: Schema.String,
  conversation_id: Schema.String,
  sender_id: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  attachments: Schema.Array(Attachment),
});
export type Message = typeof Message.Type;

export const Conversation = Schema.Struct({
  conversation_id: Schema.String,
  participant_id: Schema.NullOr(Schema.String),
  last_event_id: Schema.String,
  last_text: Schema.NullOr(Schema.String),
  last_at: Schema.String,
  messages: Schema.Finite,
});
export type Conversation = typeof Conversation.Type;

export interface Member {
  readonly owner_id: string;
  readonly x_user_id: string;
  readonly username: string | null;
  readonly primed_at: number | null;
}

export const participantOf = (conversationId: string, xUserId: string) => {
  const ids = conversationId.split("-");
  return ids.length === 2 && ids.includes(xUserId)
    ? (ids.find((id) => id !== xUserId) ?? xUserId)
    : null;
};

export const oneToOneConversation = (a: string, b: string) =>
  [a, b].sort((x, y) => x.length - y.length || (x < y ? -1 : x > y ? 1 : 0)).join("-");

export const attachmentPath = (mediaKey: string) => `/attachments/${encodeURIComponent(mediaKey)}`;

export const mediaFile = (ownerId: string, mediaKey: string) =>
  `/media/${encodeURIComponent(ownerId)}/${encodeURIComponent(mediaKey)}`;

export const member = (ownerId: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    sql<Member>`SELECT owner_id, x_user_id, username, primed_at FROM members WHERE owner_id = ${ownerId}`.pipe(
      Effect.map((rows) => rows[0]),
    ),
  );

export const saveMember = (ownerId: string, xUserId: string, username: string | null) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) =>
      sql`INSERT INTO members (owner_id, x_user_id, username) VALUES (${ownerId}, ${xUserId}, ${username})
        ON CONFLICT (owner_id) DO UPDATE SET x_user_id = excluded.x_user_id, username = excluded.username`,
  );

export const markPrimed = (ownerId: string, at: number) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) => sql`UPDATE members SET primed_at = ${at} WHERE owner_id = ${ownerId}`,
  );

export const ownersOfXUser = (xUserId: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    sql<{ owner_id: string }>`SELECT owner_id FROM members WHERE x_user_id = ${xUserId}`.pipe(
      Effect.map((rows) => rows.map((row) => row.owner_id)),
    ),
  );

export const storeEvents = (
  ownerId: string,
  xUserId: string,
  events: ReadonlyArray<DmEvent>,
  media: ReadonlyArray<Media>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const known = new Map(media.map((item) => [item.media_key, item]));
    let stored = 0;
    for (const event of events) {
      if (event.event_type !== "MessageCreate") continue;
      const conversationId =
        event.dm_conversation_id ??
        (event.sender_id === undefined
          ? undefined
          : oneToOneConversation(event.sender_id, xUserId));
      if (conversationId === undefined) continue;
      const createdAt = event.created_at ?? new Date(0).toISOString();
      const mediaKeys = event.attachments?.media_keys ?? [];
      const inserted = yield* sql<{ event_id: string }>`
        INSERT INTO dm_events (owner_id, event_id, conversation_id, sender_id, text, created_at, media_keys)
        VALUES (${ownerId}, ${event.id}, ${conversationId}, ${event.sender_id ?? null}, ${event.text ?? null}, ${createdAt}, ${JSON.stringify(mediaKeys)})
        ON CONFLICT (owner_id, event_id) DO NOTHING
        RETURNING event_id`;
      stored += inserted.length;
      yield* sql`
        INSERT INTO conversations (owner_id, conversation_id, participant_id, last_event_id, last_text, last_at)
        VALUES (${ownerId}, ${conversationId}, ${participantOf(conversationId, xUserId)}, ${event.id}, ${event.text ?? null}, ${createdAt})
        ON CONFLICT (owner_id, conversation_id) DO UPDATE SET
          last_event_id = excluded.last_event_id, last_text = excluded.last_text, last_at = excluded.last_at
        WHERE excluded.last_at > conversations.last_at`;
      for (const key of mediaKeys) {
        const item = known.get(key);
        const source = item === undefined ? undefined : mediaSource(item);
        yield* sql`
          INSERT INTO media (owner_id, media_key, event_id, type, source_url, content_type)
          VALUES (${ownerId}, ${key}, ${event.id}, ${item?.type ?? "unknown"}, ${source?.url ?? null}, ${source?.contentType ?? null})
          ON CONFLICT (owner_id, media_key) DO UPDATE SET
            source_url = coalesce(media.source_url, excluded.source_url),
            content_type = coalesce(media.content_type, excluded.content_type),
            type = CASE WHEN media.type = 'unknown' THEN excluded.type ELSE media.type END`;
      }
    }
    return stored;
  });

export const conversations = (ownerId: string) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) =>
      sql<Conversation>`
      SELECT c.conversation_id, c.participant_id, c.last_event_id, c.last_text, c.last_at,
        (SELECT count(*) FROM dm_events e WHERE e.owner_id = c.owner_id AND e.conversation_id = c.conversation_id) AS messages
      FROM conversations c WHERE c.owner_id = ${ownerId}
      ORDER BY c.last_at DESC`,
  );

interface MessageRow {
  readonly event_id: string;
  readonly conversation_id: string;
  readonly sender_id: string | null;
  readonly text: string | null;
  readonly created_at: string;
  readonly media_keys: string;
}

interface MediaRow {
  readonly media_key: string;
  readonly type: string;
  readonly content_type: string | null;
  readonly size: number | null;
  readonly received_bytes: number | null;
  readonly stored_fnv1a: string | null;
  readonly stored_at: number | null;
}

export const attachmentOf = (row: MediaRow): Attachment => ({
  media_key: row.media_key,
  type: row.type,
  stored: row.stored_at !== null,
  content_type: row.content_type,
  size: row.size,
  received: row.received_bytes,
  fnv1a: row.stored_fnv1a,
  path: attachmentPath(row.media_key),
});

export const messages = (ownerId: string, conversationId: string, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<MessageRow>`
      SELECT event_id, conversation_id, sender_id, text, created_at, media_keys FROM (
        SELECT * FROM dm_events WHERE owner_id = ${ownerId} AND conversation_id = ${conversationId}
        ORDER BY created_at DESC, event_id DESC LIMIT ${limit}
      ) ORDER BY created_at ASC, event_id ASC`;
    const media = yield* sql<MediaRow>`
      SELECT media_key, type, content_type, size, received_bytes, stored_fnv1a, stored_at FROM media
      WHERE owner_id = ${ownerId} AND event_id IN (
        SELECT event_id FROM dm_events WHERE owner_id = ${ownerId} AND conversation_id = ${conversationId}
      )`;
    const byKey = new Map(media.map((row) => [row.media_key, row]));
    return rows.map((row): Message => ({
      id: row.event_id,
      conversation_id: row.conversation_id,
      sender_id: row.sender_id,
      text: row.text,
      created_at: row.created_at,
      attachments: (JSON.parse(row.media_keys) as ReadonlyArray<string>).flatMap((key) => {
        const found = byKey.get(key);
        return found === undefined ? [] : [attachmentOf(found)];
      }),
    }));
  });

export interface StoredMedia extends MediaRow {
  readonly source_url: string | null;
}

export const mediaRow = (ownerId: string, mediaKey: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    sql<StoredMedia>`
      SELECT media_key, type, content_type, size, received_bytes, stored_fnv1a, stored_at, source_url FROM media
      WHERE owner_id = ${ownerId} AND media_key = ${mediaKey}`.pipe(Effect.map((rows) => rows[0])),
  );

export const unstoredMedia = (ownerId: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    sql<{ media_key: string }>`
      SELECT media_key FROM media WHERE owner_id = ${ownerId} AND stored_at IS NULL AND source_url IS NOT NULL`.pipe(
      Effect.map((rows) => rows.map((row) => row.media_key)),
    ),
  );

export const noteReceived = (ownerId: string, mediaKey: string, bytes: number) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) =>
      sql`UPDATE media SET received_bytes = ${bytes} WHERE owner_id = ${ownerId} AND media_key = ${mediaKey}`,
  );

export const markStored = (
  ownerId: string,
  mediaKey: string,
  stored: {
    readonly contentType: string;
    readonly size: number;
    readonly fnv1a: string;
    readonly at: number;
  },
) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) =>
      sql`UPDATE media SET
          content_type = CASE WHEN ${stored.contentType} = 'application/octet-stream' AND content_type IS NOT NULL
            THEN content_type ELSE ${stored.contentType} END,
          size = ${stored.size}, received_bytes = ${stored.size}, stored_fnv1a = ${stored.fnv1a},
          stored_at = ${stored.at}
        WHERE owner_id = ${ownerId} AND media_key = ${mediaKey}`,
  );
