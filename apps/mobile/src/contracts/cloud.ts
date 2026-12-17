import Constants from "expo-constants";
import { Schema } from "effect";

export const cloud = {
  api: "https://api.executor.sh",
  dashboard: "https://app.executor.sh",
} as const;

// external: Cloud accepts native OAuth redirects only on a reverse-domain private-use scheme without an authority, so the scheme is the bundle identifier.
export const redirectUri = () => {
  const scheme = Constants.expoConfig?.scheme;
  if (typeof scheme !== "string") throw new Error("The app config has no URL scheme.");
  return `${scheme}:/auth/callback`;
};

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
