import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/http-api";
import { FullMessage, Message } from "./messages.ts";
import { Note } from "./notes.ts";

export const MailError = [HttpApiError.Unauthorized, HttpApiError.ServiceUnavailable] as const;

export class InboxGroup extends HttpApiGroup.make("inbox").add(
  HttpApiEndpoint.get("list", "/api/inbox", {
    query: { q: Schema.optional(Schema.String) },
    success: Schema.Array(Message),
    error: MailError,
  }),
  HttpApiEndpoint.get("read", "/api/messages/:id", {
    params: { id: Schema.String },
    success: Schema.Struct({ message: FullMessage, notes: Schema.Array(Note) }),
    error: MailError,
  }),
  HttpApiEndpoint.post("archive", "/api/messages/:id/archive", {
    params: { id: Schema.String },
    success: Message,
    error: MailError,
  }),
  HttpApiEndpoint.post("star", "/api/messages/:id/star", {
    params: { id: Schema.String },
    payload: Schema.Struct({ starred: Schema.Boolean }),
    success: Message,
    error: MailError,
  }),
  HttpApiEndpoint.post("note", "/api/messages/:id/notes", {
    params: { id: Schema.String },
    payload: Schema.Struct({ text: Schema.String.check(Schema.isMinLength(1)) }),
    success: Note,
    error: MailError,
  }),
) {}

export class Api extends HttpApi.make("gmail").add(InboxGroup) {}
