/**
 * The notes API, defined once with Effect's `HttpApi`. The server implements
 * it (`notes-http.ts`) and the page calls it through a client made from this
 * same definition (`ui/src/main.tsx`), so both sides are typed from here.
 */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/http-api";

export const Note = Schema.Struct({
  id: Schema.Number,
  text: Schema.String,
  created_at: Schema.Number,
});
export type Note = typeof Note.Type;

export class NotesGroup extends HttpApiGroup.make("notes").add(
  HttpApiEndpoint.get("list", "/api/notes", {
    success: Schema.Array(Note),
    error: HttpApiError.Unauthorized,
  }),
  HttpApiEndpoint.post("add", "/api/notes", {
    payload: Schema.Struct({ text: Schema.String.check(Schema.isMinLength(1)) }),
    success: Note,
    error: HttpApiError.Unauthorized,
  }),
) {}

export class Api extends HttpApi.make("notes").add(NotesGroup) {}
