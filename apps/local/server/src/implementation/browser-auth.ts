import type { BridgeAuth, BridgeAuthRefusal } from "@executor-js/browser-bridge/effect";
import { grantAuthorization, grantRefusal, type GrantPolicy } from "@executor-js/mcp-auth";
import { Effect } from "effect";

const LOCAL_LIMITED_GRANT_REFUSAL: BridgeAuthRefusal = {
  status: 403,
  code: "limited_grant",
  error: "Browser control requires full access. Grant full access or use the local server API key.",
};

export const localBrowserApiPrincipal = (
  presentedAuthorization: boolean,
  bearerMatches: boolean,
  headerKeyMatches: boolean,
): { readonly principal: { readonly userId: "local" } | null } => {
  const matches = presentedAuthorization ? bearerMatches : headerKeyMatches;
  return { principal: matches ? { userId: "local" } : null };
};

export const localBrowserOAuthAllowed = (policy: GrantPolicy): boolean => {
  const authorization = grantAuthorization(policy);
  return authorization.actions.kind === "all" && authorization.tools.kind === "all";
};

export interface LocalBrowserOAuthResult {
  readonly grant: Parameters<typeof grantRefusal>[0];
}

export const authenticateLocalBrowserApi = (
  request: Request,
  options: {
    readonly matchBearer: (authorization: string) => boolean;
    readonly matchHeaderKey: (headerKey: string | undefined) => boolean;
    readonly authenticateOAuth: (
      headers: Headers,
    ) => Effect.Effect<
      LocalBrowserOAuthResult,
      { readonly _tag: "LocalMcpUnauthorized" } | { readonly _tag: "LocalMcpAuthUnavailable" }
    >;
  },
): Effect.Effect<BridgeAuth> =>
  Effect.gen(function* () {
    const authorization = request.headers.get("authorization");
    if (authorization !== null) {
      if (options.matchBearer(authorization)) {
        return localBrowserApiPrincipal(true, true, false);
      }
      return yield* options.authenticateOAuth(request.headers).pipe(
        Effect.map(({ grant }): BridgeAuth => {
          if (grantRefusal(grant) !== undefined || !localBrowserOAuthAllowed(grant.policy)) {
            return { principal: null, refusal: LOCAL_LIMITED_GRANT_REFUSAL };
          }
          return localBrowserApiPrincipal(true, true, false);
        }),
        Effect.catchTags({
          LocalMcpUnauthorized: () => Effect.succeed(localBrowserApiPrincipal(true, false, false)),
          LocalMcpAuthUnavailable: () =>
            Effect.succeed({ principal: null, unavailable: true } satisfies BridgeAuth),
        }),
      );
    }
    const headerKey = request.headers.get("x-api-key") ?? undefined;
    return localBrowserApiPrincipal(false, false, options.matchHeaderKey(headerKey));
  });

export const localBrowserPageHostAllowed = (
  host: string,
  port: number,
  browserOrigin?: string,
): boolean => {
  const allowed = [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    ...(browserOrigin === undefined ? [] : [browserOrigin]),
  ];
  return allowed.some((origin) => {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  });
};

export const localBrowserPagePrincipal = (
  hostAllowed: boolean,
  signedIn: boolean,
): { readonly principal: { readonly userId: "local" } | null } => ({
  principal: hostAllowed && signedIn ? { userId: "local" } : null,
});
