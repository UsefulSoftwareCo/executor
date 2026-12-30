import { Schema } from "effect";

/** Nobody is signed in on this page: an outsider on a public path, or a session that ended. */
export class NotSignedIn extends Schema.TaggedError<NotSignedIn>()("NotSignedIn", {
  message: Schema.String,
}) {}

/** Executor could not be reached from the page, or answered with something the page could not read. */
export class PageRequestFailed extends Schema.TaggedError<PageRequestFailed>()(
  "PageRequestFailed",
  {
    message: Schema.String,
    status: Schema.optionalKey(Schema.Number),
  },
) {}
