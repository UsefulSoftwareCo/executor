import { Schema } from "effect";

export class AppsHostUnavailable extends Schema.TaggedError<AppsHostUnavailable>()(
  "AppsHostUnavailable",
  { message: Schema.String },
) {}
