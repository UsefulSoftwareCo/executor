import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

export const Note = Schema.Struct({
  id: Schema.Finite,
  message_id: Schema.String,
  subject: Schema.String,
  text: Schema.String,
  created_at: Schema.Finite,
});
export type Note = typeof Note.Type;

export const add = (userId: string, note: { messageId: string; subject: string; text: string }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<Note>`
      INSERT INTO notes (user_id, message_id, subject, text, created_at)
      VALUES (${userId}, ${note.messageId}, ${note.subject}, ${note.text}, ${now})
      RETURNING id, message_id, subject, text, created_at`;
    return rows[0]!;
  }).pipe(Effect.orDie);

export const forMessage = (userId: string, messageId: string) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) => sql<Note>`
      SELECT id, message_id, subject, text, created_at FROM notes
      WHERE user_id = ${userId} AND message_id = ${messageId} ORDER BY id`,
  ).pipe(Effect.orDie);

export const all = (userId: string) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) => sql<Note>`
      SELECT id, message_id, subject, text, created_at FROM notes
      WHERE user_id = ${userId} ORDER BY id`,
  ).pipe(Effect.orDie);
