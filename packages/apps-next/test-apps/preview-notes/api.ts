import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/http-api";

export const Note = Schema.Struct({
  id: Schema.Number,
  text: Schema.String,
  created_at: Schema.Number,
});
export type Note = typeof Note.Type;

export const Profile = Schema.Struct({
  greeting: Schema.String,
  github: Schema.NullOr(Schema.String),
});

export class NotesGroup extends HttpApiGroup.make("notes").add(
  HttpApiEndpoint.get("list", "/api/notes", {
    query: { q: Schema.optional(Schema.String) },
    success: Schema.Array(Note),
    error: HttpApiError.Unauthorized,
  }),
  HttpApiEndpoint.post("add", "/api/notes", {
    payload: Schema.Struct({ text: Schema.String.check(Schema.isMinLength(1)) }),
    success: Note,
    error: HttpApiError.Unauthorized,
  }),
  HttpApiEndpoint.get("profile", "/api/profile", {
    success: Profile,
    error: HttpApiError.Unauthorized,
  }),
) {}

export class Api extends HttpApi.make("notes").add(NotesGroup) {}
