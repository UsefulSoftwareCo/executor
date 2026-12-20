import { HttpUrl } from "@executor-js/sdk/core";
import type { SessionAuthentication } from "../contracts/auth.ts";

export const accountOAuthRedirectUri = (
  auth: Pick<typeof SessionAuthentication.Service, "origin" | "oauthRedirectUri">,
) =>
  HttpUrl.make(
    new URL(auth.oauthRedirectUri ?? new URL("/api/oauth/callback", auth.origin).href).href,
  );
