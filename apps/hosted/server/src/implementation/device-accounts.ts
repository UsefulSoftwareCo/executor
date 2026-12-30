import { isolatedApps } from "./device-account-cookie.ts";
import { isHostOnlyCookie } from "../contracts/browser.ts";
import type { BetterAuthPlugin, GenericEndpointContext } from "@better-auth/core";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { deleteSessionCookie, expireCookie, setSessionCookie } from "better-auth/cookies";
import { runAuth, sessionGrantResource } from "@executor-js/mcp-auth/oauth";
import { Option, Schema } from "effect";

const limit = 5;
const accessLifetimeMs = 60 * 60_000;
const Saved = Schema.fromJsonString(
  Schema.Struct({
    accounts: Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(limit)),
  }),
);
const Selection = Schema.Struct({ userId: Schema.NonEmptyString });
const cookie = (ctx: GenericEndpointContext) =>
  ctx.context.createAuthCookie("device_accounts", {
    path: isHostOnlyCookie(ctx.context.authCookies.sessionToken.name) ? "/" : "/api/auth",
    httpOnly: true,
    sameSite: "lax",
  });

const savedTokens = async (ctx: GenericEndpointContext) => {
  const value = await ctx.getSignedCookie(cookie(ctx).name, ctx.context.secret);
  if (typeof value !== "string") return [];
  return Option.match(Schema.decodeUnknownOption(Saved)(value), {
    onNone: () => [],
    onSome: ({ accounts }) => [...accounts],
  });
};
const read = async (ctx: GenericEndpointContext) => {
  const tokens = await savedTokens(ctx);
  if (!tokens.length) return [];
  const sessions = await ctx.context.internalAdapter.findSessions(tokens, {
    onlyActiveSessions: true,
  });
  return sessions.filter(
    ({ session }) =>
      session.expiresAt.getTime() > Date.now() &&
      !("impersonatedBy" in session && session.impersonatedBy),
  );
};
type SavedSession = Awaited<ReturnType<typeof read>>[number];

const write = async (ctx: GenericEndpointContext, sessions: readonly SavedSession[]) => {
  const target = cookie(ctx);
  if (!sessions.length) return expireCookie(ctx, target);
  const accounts = sessions.map(({ session }) => session.token);
  await ctx.setSignedCookie(
    target.name,
    Schema.encodeSync(Saved)({ accounts }),
    ctx.context.secret,
    {
      ...target.attributes,
      maxAge: Math.ceil(
        (Math.max(...sessions.map(({ session }) => session.expiresAt.getTime())) - Date.now()) /
          1000,
      ),
    },
  );
};

const current = async (ctx: GenericEndpointContext) => {
  ctx.setHeader("cache-control", "no-store");
  const active = await getSessionFromCtx(ctx, { disableCookieCache: true, disableRefresh: true });
  if (active === null) return null;
  if (
    active.session.impersonatedBy ||
    Option.isSome(await runAuth(sessionGrantResource(ctx.context.adapter, active.session.id)))
  )
    throw new APIError("FORBIDDEN");
  return active;
};

const change = async (ctx: GenericEndpointContext, userId?: string) => {
  const active = await current(ctx);
  const accounts = await read(ctx);
  const saved = accounts.filter(({ user }) => user.id !== active?.user.id);
  const selected = saved.find(({ user }) => user.id === userId);
  if (userId !== undefined && !selected) throw new APIError("UNAUTHORIZED");
  if (userId === undefined && !active) throw new APIError("UNAUTHORIZED");
  const remaining = saved.filter(({ user }) => user.id !== userId);
  if (active) {
    if (remaining.length >= limit - 1 && !selected)
      throw new APIError("BAD_REQUEST", {
        code: "ACCOUNT_LIMIT",
        message: "Sign out of an account before adding another.",
      });
    const replaced = accounts.filter(
      ({ user, session }) => user.id === active.user.id && session.id !== active.session.id,
    );
    if (replaced.length)
      await ctx.context.internalAdapter.deleteSessions(
        replaced.map(({ session }) => session.token),
      );
    remaining.unshift(active);
  }
  await write(ctx, remaining);
  const secure = ctx.context.authCookies.sessionToken.attributes.secure === true;
  ctx.setCookie(secure ? `__Host-${isolatedApps}` : isolatedApps, "1", {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "lax",
    maxAge: 365 * 24 * 60 * 60,
  });
  if (selected) await setSessionCookie(ctx, selected);
  else deleteSessionCookie(ctx);
  return { success: true };
};

export const deviceAccounts = {
  id: "executor-device-accounts",
  endpoints: {
    savedAccounts: createAuthEndpoint(
      "/device-accounts/list",
      { method: "GET", requireHeaders: true },
      async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        const saved = await read(ctx);
        if (saved.length === 0) return [];
        const active = await current(ctx);
        return saved
          .filter(({ user }) => user.id !== active?.user.id)
          .map(({ user }) => ({
            id: user.id,
            name: user.name,
            email: user.email,
            image: user.image ?? null,
          }));
      },
    ),
    addAccount: createAuthEndpoint(
      "/device-accounts/add",
      { method: "POST", requireHeaders: true },
      async (ctx) => change(ctx),
    ),
    switchAccount: createAuthEndpoint(
      "/device-accounts/switch",
      { method: "POST", requireHeaders: true },
      async (ctx) => {
        const selected = Schema.decodeUnknownOption(Selection)(ctx.body);
        if (Option.isNone(selected)) throw new APIError("BAD_REQUEST");
        return change(ctx, selected.value.userId);
      },
    ),
  },
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === "/sign-out",
        handler: createAuthMiddleware(async (ctx) => {
          const all = ctx.request?.headers.get("x-executor-sign-out-all") === "1";
          if (all) {
            const tokens = await savedTokens(ctx);
            if (!tokens.length) return;
            await ctx.context.internalAdapter.deleteSessions(tokens);
            return write(ctx, []);
          }
          const saved = await read(ctx);
          if (!saved.length) return;
          const active = await getSessionFromCtx(ctx, { disableRefresh: true });
          const revoke = saved.filter(({ user }) => user.id === active?.user.id);
          if (!revoke.length) return;
          await ctx.context.internalAdapter.deleteSessions(
            revoke.map(({ session }) => session.token),
          );
          await write(
            ctx,
            saved.filter(({ user }) => user.id !== active?.user.id),
          );
        }),
      },
    ],
    after: [
      {
        // external: Better Auth's own endpoint skips sessions that have already expired.
        matcher: (ctx) => ctx.path === "/revoke-other-sessions",
        handler: createAuthMiddleware(async (ctx) => {
          if (ctx.context.returned instanceof Error) return;
          const active = await getSessionFromCtx(ctx, { disableRefresh: true });
          if (active === null) return;
          const now = Date.now();
          const expired = (await ctx.context.internalAdapter.listSessions(active.user.id)).filter(
            ({ expiresAt }) =>
              expiresAt.getTime() <= now && expiresAt.getTime() > now - accessLifetimeMs,
          );
          if (expired.length)
            await ctx.context.internalAdapter.deleteSessions(expired.map(({ token }) => token));
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;
