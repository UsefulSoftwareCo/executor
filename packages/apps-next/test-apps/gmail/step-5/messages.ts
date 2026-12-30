import { Schema } from "effect";

export const Message = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  from: Schema.String,
  to: Schema.String,
  subject: Schema.String,
  date: Schema.String,
  snippet: Schema.String,
  labels: Schema.Array(Schema.String),
  listId: Schema.NullOr(Schema.String),
});
export type Message = typeof Message.Type;

export const FullMessage = Schema.Struct({ ...Message.fields, body: Schema.String });
export type FullMessage = typeof FullMessage.Type;
