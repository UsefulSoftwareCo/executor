import { Schema } from "effect";

export const cloud = {
  api: "https://api.executor.sh",
  dashboard: "https://app.executor.sh",
} as const;

export const Session = Schema.Struct({
  clientId: Schema.NonEmptyString,
  accessToken: Schema.NonEmptyString,
  refreshToken: Schema.NonEmptyString,
  expiresAt: Schema.Number,
});
export type Session = typeof Session.Type;

export class SignInFailed extends Schema.TaggedError<SignInFailed>()("SignInFailed", {
  reason: Schema.Literals(["discovery", "registration", "cancelled", "exchange"]),
}) {}

export class SignedOut extends Schema.TaggedError<SignedOut>()("SignedOut", {}) {}

export class CloudUnavailable extends Schema.TaggedError<CloudUnavailable>()(
  "CloudUnavailable",
  {},
) {}

export class AppHasNoPage extends Schema.TaggedError<AppHasNoPage>()("AppHasNoPage", {}) {}
