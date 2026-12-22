import { Effect, Layer } from "effect";

import {
  IdentityProvider,
  NoOrganization,
  Unauthorized,
  Unavailable,
} from "@executor-js/api/server";

import { BetterAuth } from "./better-auth";
import {
  ACCESS_UNAVAILABLE_MESSAGE,
  NOT_A_MEMBER_MESSAGE,
  resolveCallerSession,
  resolveInstanceMembership,
} from "./membership";

// ---------------------------------------------------------------------------
// The self-host identity seam — the production implementation of the shared
// `IdentityProvider` from `@executor-js/api/server`, which resolves an incoming
// request to a Principal. WorkOS (cloud) and Better Auth (self-host) are
// interchangeable implementations of the same tag; nothing downstream knows
// which is wired.
//
//   - succeeds with a Principal      -> authenticated
//   - fails Unauthorized             -> no/invalid credential (renders 401)
//   - fails NoOrganization           -> valid credential, not a member of the
//                                       instance org (renders 403)
//   - fails Unavailable              -> the auth store could not be read (503)
//
// `betterAuthIdentityLayer` is the only production provider. The trivial fake
// identities tests inject live in `src/testing/test-app.ts`.
// ---------------------------------------------------------------------------

const bearerToken = (headers: Headers): string | undefined => {
  const authorization = headers.get("authorization");
  if (!authorization) return undefined;
  return authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice(7).trim() || undefined
    : undefined;
};

// ---------------------------------------------------------------------------
// The production IdentityProvider: resolve a request to a Better Auth session
// and map it to a neutral Principal. Three credential shapes resolve here:
//   - session cookie (browser SPA)
//   - Bearer session token (bearer plugin)
//   - Bearer API key — the apiKey plugin reads `x-api-key`, so when the normal
//     resolution fails we retry with the Bearer value as x-api-key, which (with
//     enableSessionForAPIKeys) mints the owner's session. This is what lets a
//     generated API key authenticate the API + MCP endpoint as a Bearer token.
// Single-org instance, so organizationName is the boot-cached org name.
// ---------------------------------------------------------------------------

export const betterAuthIdentityLayer: Layer.Layer<IdentityProvider, never, BetterAuth> =
  Layer.effect(IdentityProvider)(
    Effect.gen(function* () {
      const betterAuth = yield* BetterAuth;
      const { organizationId, organizationName, organizationSlug } = betterAuth;
      return IdentityProvider.of({
        authenticate: (request) =>
          Effect.gen(function* () {
            let resolved = yield* resolveCallerSession(betterAuth, request.headers);
            if (!resolved) {
              const token = bearerToken(request.headers);
              if (token) {
                resolved = yield* resolveCallerSession(betterAuth, { "x-api-key": token });
              }
            }
            // No session resolved from any credential shape -> unauthenticated.
            // The middleware's failure strategy renders this as a 401.
            if (!resolved) return yield* new Unauthorized();
            // Authenticated is not the same as a member: the current membership
            // decides, always in the INSTANCE org.
            const orgRole = yield* resolveInstanceMembership(betterAuth, resolved.user.id);
            if (orgRole === null) {
              return yield* new NoOrganization({ message: NOT_A_MEMBER_MESSAGE });
            }
            return {
              kind: "member" as const,
              accountId: resolved.user.id,
              organizationId,
              organizationName,
              organizationSlug,
              email: resolved.user.email,
              name: resolved.user.name ?? null,
              avatarUrl: resolved.user.image ?? null,
              roles: (resolved.user.role ?? "user")
                .split(",")
                .map((role) => role.trim())
                .filter((role) => role.length > 0),
              orgRoleModel: "organization" as const,
              orgRole,
            };
          }).pipe(
            Effect.catchTag("AccessUnavailable", () =>
              Effect.fail(new Unavailable({ message: ACCESS_UNAVAILABLE_MESSAGE })),
            ),
          ),
      });
    }),
  );
