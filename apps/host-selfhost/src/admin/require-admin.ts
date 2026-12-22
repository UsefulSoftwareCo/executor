// ---------------------------------------------------------------------------
// THE self-host admin gate. One implementation, shared by every admin plane:
// the invite-code API (`handlers.ts`) and the admin users API
// (`admin-users-api.ts`). Both planes report on, or grant power over, the whole
// instance, so they must agree on exactly who counts as an admin — and there is
// only one way to be wrong here, so there is only one place to be right.
//
// WHY THIS IS NOT `getActiveMember`.
//
// Both planes previously authorized with `auth.api.getActiveMember({ headers
// })`. That endpoint resolves the caller's membership in
// `session.activeOrganizationId` — a field the CALLER controls. Better Auth's
// organization plugin exposes `POST /organization/create` (mounted bare,
// `allowUserToCreateOrganization` defaults to true) and `POST
// /organization/set-active`, so any authenticated member could create an
// organization of their own, become its `owner` (the creator role), have that
// org set active, and then present a session whose active org is one they own.
// `getActiveMember` would answer `role: "owner"` — for THEIR org — and the gate
// would open. Meanwhile the reads underneath are scoped to the instance's
// boot-seeded org, so the escalated caller read the real instance: every user's
// externalId/createdAt/lastSeenAt and their whole connection inventory on one
// plane, and a live `role: "admin"` invite code (durable escalation) on the
// other.
//
// The bug is that the gate and the data disagreed about WHICH organization the
// request was about. This gate removes the disagreement by naming the
// instance's organization explicitly, so the authorization decision is made
// against the same org the reads are scoped to and nothing the caller sends can
// redirect it.
//
// HOW. `resolveInstanceMembership` (auth/membership.ts) reads the caller's rows
// for THE INSTANCE'S organization id and ignores `session.activeOrganizationId`
// entirely, so a caller who owns ten organizations of their own still resolves
// to "not a member" unless they were actually invited to this one.
//
// Defense in depth lives in `auth/better-auth.ts`, which now mounts
// `organization({ allowUserToCreateOrganization: false })` so the first step of
// the escalation is refused too. Either fix alone closes the hole; the gate is
// the load-bearing one, because it is what makes the authorization decision
// correct rather than merely making one route to it harder.
// ---------------------------------------------------------------------------

import { Effect } from "effect";

import { BetterAuth } from "../auth/better-auth";
import { resolveCallerSession, resolveInstanceMembership } from "../auth/membership";

/**
 * Why the caller was refused, in the vocabulary both planes share.
 *
 * The two planes render refusals through their OWN error classes
 * (`AdminUnauthorized` / `AdminUsersUnauthorized`, and so on), because those
 * are what their respective HttpApi contracts declare. So the gate decides, and
 * each caller translates — rather than the gate importing one plane's errors
 * and the other plane mapping between two error vocabularies.
 */
export type AdminGateDenial = "unauthorized" | "forbidden" | "unavailable";

/** What a caller who passed the gate is. `userId` is the Better Auth `user.id`
 *  — the same id `auth/identity.ts` binds as the accountId, which is what the
 *  invite plane records as `createdBy`. */
export interface InstanceAdmin {
  readonly userId: string;
}

/**
 * Authorize the caller as an owner/admin OF THE INSTANCE'S ORGANIZATION.
 *
 * Fails with `"unauthorized"` when there is no session at all, and
 * `"forbidden"` when there is a session that is not an owner/admin member of
 * the instance org — including a session belonging to an owner of some OTHER
 * organization, which is the escalation this gate exists to refuse.
 *
 * A read that fails is `"unavailable"`: refused like the others, but reported as
 * a retryable fault instead of as a wrong answer about the caller.
 */
export const requireInstanceAdmin = (
  headers: Headers,
): Effect.Effect<InstanceAdmin, AdminGateDenial, BetterAuth> =>
  Effect.gen(function* () {
    const betterAuth = yield* BetterAuth;
    const session = yield* resolveCallerSession(betterAuth, headers);
    if (!session) return yield* Effect.fail<AdminGateDenial>("unauthorized");
    if ((yield* resolveInstanceMembership(betterAuth, session.user.id)) !== "admin") {
      return yield* Effect.fail<AdminGateDenial>("forbidden");
    }
    return { userId: session.user.id };
  }).pipe(Effect.catchTag("AccessUnavailable", () => Effect.fail<AdminGateDenial>("unavailable")));
