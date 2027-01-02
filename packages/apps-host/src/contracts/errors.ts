import { Schema } from "effect";

export class AppsHostUnavailable extends Schema.TaggedError<AppsHostUnavailable>()(
  "AppsHostUnavailable",
  { message: Schema.String },
) {}

export class AppRemovalLate extends Schema.TaggedError<AppRemovalLate>()("AppRemovalLate", {
  app: Schema.String,
  step: Schema.String,
  failures: Schema.Int,
  since: Schema.String,
}) {}
