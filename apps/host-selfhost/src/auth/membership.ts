// ---------------------------------------------------------------------------
// THE self-host access check. A valid Better Auth credential proves who the
// caller is, not that they belong here. Every path that turns a credential into
// access resolves the session and the CURRENT membership through this file.
//
// Three answers, kept apart on purpose:
//   - a session / a role -> proceed
//   - `null`             -> no usable session, or NOT a member: refuse
//   - AccessUnavailable  -> the read failed: refuse, but as a retryable fault.
//                           It is neither a grant nor a removal.
//
// The membership read goes through Better Auth's own adapter (no session headers
// needed, so the HTTP, MCP OAuth and approval planes share it) and always names
// the INSTANCE org, never `session.activeOrganizationId`.
// ---------------------------------------------------------------------------

import { isAPIError } from "better-auth/api";
import { Data, Effect } from "effect";

import type { BetterAuthHandle } from "./better-auth";

/** Carries no cause: a storage error can quote SQL and bound values. */
export class AccessUnavailable extends Data.TaggedError("AccessUnavailable")<{}> {}

export type InstanceOrgRole = "admin" | "member";

export const NOT_A_MEMBER_MESSAGE = "You are not a member of this organization";
export const ACCESS_UNAVAILABLE_MESSAGE = "Authentication temporarily unavailable";

type AuthRef = Pick<BetterAuthHandle, "auth">;
export type CallerSession = NonNullable<
  Awaited<ReturnType<BetterAuthHandle["auth"]["api"]["getSession"]>>
>;

/**
 * Better Auth writes a member's roles as a comma-separated list, so membership
 * in the privileged set is tested per role, not by equality on the whole field.
 */
export const isPrivileged = (role: string): boolean =>
  role
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "owner" || part === "admin");

/**
 * Self-host has no impersonation: such a session is never created
 * (./better-auth.ts), and never accepted.
 */
export const isImpersonation = (session: object): boolean =>
  "impersonatedBy" in session && session.impersonatedBy != null && session.impersonatedBy !== "";

/** Run a Better Auth read; anything but a client-side refusal is a fault. */
const readAuth = <A>(read: () => Promise<A>): Effect.Effect<A | null, AccessUnavailable> =>
  Effect.tryPromise({ try: read, catch: (cause) => cause }).pipe(
    Effect.catch((cause) =>
      isAPIError(cause) && cause.statusCode < 500
        ? Effect.succeed(null)
        : Effect.logError("self-host access check could not read the auth store").pipe(
            Effect.andThen(Effect.fail(new AccessUnavailable())),
          ),
    ),
  );

/** Whatever session the headers carry, impersonation included. */
export const resolveAnySession = (
  { auth }: AuthRef,
  headers: Headers | Record<string, string>,
): Effect.Effect<CallerSession | null, AccessUnavailable> =>
  readAuth(() => auth.api.getSession({ headers }));

/** The caller's own session, or `null` when the headers carry none we accept. */
export const resolveCallerSession = (
  ref: AuthRef,
  headers: Headers | Record<string, string>,
): Effect.Effect<CallerSession | null, AccessUnavailable> =>
  resolveAnySession(ref, headers).pipe(
    Effect.map((resolved) =>
      resolved === null || isImpersonation(resolved.session) ? null : resolved,
    ),
  );

/** The user an unexpired MCP OAuth access token was issued to. */
export const resolveMcpTokenUser = (
  { auth }: AuthRef,
  headers: Headers,
): Effect.Effect<Awaited<ReturnType<UserLookup>> | null, AccessUnavailable> =>
  readAuth(async () => {
    const token = await auth.api.getMcpSession({ headers });
    // GOTCHA: getMcpSession does NOT validate accessTokenExpiresAt — an expired
    // token still resolves. Reject it here.
    if (!token || new Date(token.accessTokenExpiresAt).getTime() < Date.now()) return null;
    return (await auth.$context).internalAdapter.findUserById(token.userId);
  });
type UserLookup = Awaited<BetterAuthHandle["auth"]["$context"]>["internalAdapter"]["findUserById"];

/**
 * The user's current role in the instance org, or `null` for no membership.
 */
export const resolveInstanceMembership = (
  { auth, organizationId }: Pick<BetterAuthHandle, "auth" | "organizationId">,
  userId: string,
): Effect.Effect<InstanceOrgRole | null, AccessUnavailable> =>
  readAuth(async () =>
    (await auth.$context).adapter.findMany<{ readonly role?: string | null }>({
      model: "member",
      where: [
        { field: "userId", value: userId },
        { field: "organizationId", value: organizationId },
      ],
    }),
  ).pipe(
    Effect.map((rows) => {
      if (!rows || rows.length === 0) return null;
      return rows.some((row) => row.role != null && isPrivileged(row.role)) ? "admin" : "member";
    }),
  );
