import type { BetterAuthPlugin, GenericEndpointContext } from "@better-auth/core";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { Option, Schema } from "effect";
import { isOperator, mayImpersonate, type ImpersonationPolicy } from "./impersonation-policy.ts";

export interface FoundSession {
  readonly user: { readonly id: string };
  readonly session: { readonly id: string; readonly impersonatedBy?: string | undefined };
}

export interface SessionObserver {
  readonly onSessionFound?: ((found: FoundSession) => void) | undefined;
}

const impersonatorOf = (session: Readonly<Record<string, unknown>>) =>
  typeof session.impersonatedBy === "string" ? session.impersonatedBy : undefined;
const allowedWhileImpersonating = new Set([
  "/get-session",
  "/list-sessions",
  "/list-accounts",
  "/sign-out",
  "/admin/stop-impersonating",
  "/api-key/list",
  "/api-key/get",
  "/organization/list",
  "/organization/get-organization",
  "/organization/list-members",
  "/organization/list-invitations",
  "/organization/get-full-organization",
  "/passkey/list-user-passkeys",
  "/device-accounts/list",
]);
const startsAnotherSession = [
  "/sign-in/",
  "/callback/",
  "/oauth2/callback/",
  "/sso/callback",
  "/sso/saml2/",
];

const isAllowedWhileImpersonating = (path: string | undefined) =>
  path !== undefined &&
  (allowedWhileImpersonating.has(path) ||
    startsAnotherSession.some((prefix) => path.startsWith(prefix)));

const restricted = () =>
  new APIError("FORBIDDEN", {
    code: "IMPERSONATION_RESTRICTED",
    message: "This is not available while impersonating someone.",
  });

export const guardImpersonation = async (
  ctx: GenericEndpointContext,
  policy: ImpersonationPolicy,
  onSessionFound?: SessionObserver["onSessionFound"],
) => {
  const sessions = ctx.context.internalAdapter;
  const allowed = isAllowedWhileImpersonating(ctx.path);
  let refused = false;
  ctx.context.internalAdapter = {
    ...sessions,
    findSession: async (token) => {
      const found = await sessions.findSession(token);
      if (found === null) return null;
      const impersonator = impersonatorOf(found.session);
      onSessionFound?.({
        user: { id: found.user.id },
        session: { id: found.session.id, impersonatedBy: impersonator },
      });
      if (impersonator === undefined) return found;
      if (!allowed) {
        refused = true;
        throw restricted();
      }
      if (await mayImpersonate(ctx.context.adapter, policy, impersonator)) return found;
      await sessions.deleteSession(token);
      return null;
    },
  };
  if (policy === "off" && ctx.path?.startsWith("/admin/")) throw new APIError("NOT_FOUND");
  if (allowed) return;
  const session = await getSessionFromCtx(ctx, { disableCookieCache: true, disableRefresh: true });
  if (refused || (session !== null && impersonatorOf(session.session) !== undefined))
    throw restricted();
};

const Subject = Schema.Struct({ userId: Schema.NonEmptyString });
const demotions = new Set([
  "/admin/set-role",
  "/admin/update-user",
  "/admin/ban-user",
  "/admin/remove-user",
]);

export const endImpersonations = {
  id: "executor-end-impersonations",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === "/admin/impersonate-user",
        handler: createAuthMiddleware(async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          if (session !== null && !isOperator(session.user))
            throw new APIError("FORBIDDEN", {
              code: "YOU_ARE_NOT_ALLOWED_TO_IMPERSONATE_USERS",
              message: "You are not allowed to impersonate users",
            });
        }),
      },
    ],
    after: [
      {
        matcher: (ctx) => ctx.path !== undefined && demotions.has(ctx.path),
        handler: createAuthMiddleware(async (ctx) => {
          const subject = Schema.decodeUnknownOption(Subject)(ctx.body);
          if (
            Option.isNone(subject) ||
            ctx.context.returned instanceof Error ||
            (await mayImpersonate(ctx.context.adapter, "operators", subject.value.userId))
          )
            return;
          await ctx.context.adapter.deleteMany({
            model: "session",
            where: [{ field: "impersonatedBy", value: subject.value.userId }],
          });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
