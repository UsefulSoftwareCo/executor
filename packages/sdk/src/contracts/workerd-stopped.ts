import { Schema } from "effect";

/** workerd, the program that runs apps, ended before it was ready to answer. */
export class WorkerdStopped extends Schema.TaggedError<WorkerdStopped>()("WorkerdStopped", {
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.NullOr(Schema.String),
  stderr: Schema.String,
}) {}
