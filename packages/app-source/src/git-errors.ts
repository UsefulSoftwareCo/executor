import { Schema } from "effect";

export class GitPushRefused extends Schema.TaggedError<GitPushRefused>()("GitPushRefused", {
  reason: Schema.Literals(["conflict", "refused", "transport"]),
  detail: Schema.String,
}) {}
