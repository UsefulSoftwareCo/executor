import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import {
  admin,
  bearer,
  deviceAuthorization,
  genericOAuth,
  mcp,
  organization,
} from "better-auth/plugins";
import { apiKey } from "@better-auth/api-key";
import { type Client } from "@libsql/client";
import { LibsqlDialect, type LibsqlDialectConfig } from "@libsql/kysely-libsql";
import { Context, Effect, Option, Schema } from "effect";

import { loadConfig } from "../config";
import { seedOrgAndAdmin } from "./seed";
import {
  claimUnownedOrganization,
  ensureInviteCodeTable,
  ensureOneMembershipPerUser,
  findRedeemableCode,
  redeemInviteCode,
} from "./invites";
import {
  ACCESS_UNAVAILABLE_MESSAGE,
  isImpersonation,
  NOT_A_MEMBER_MESSAGE,
  resolveAnySession,
  resolveInstanceMembership,
} from "./membership";
import { ROUTE_POLICIES } from "./route-policy";
import { isAdmitted, isOAuthCallback, ssoProviderConfig } from "./sso";

// The self-service signup gate: present only on the live (phase-2) auth
// instance, so the bootstrap seed's `createUser` — which
// runs on the gate-free phase-1 instance — is never blocked. `getAuth` is
// late-bound because the hooks call `auth.api.addMember` AFTER the instance they
// belong to is constructed (the closure resolves it at request time).
interface SignupGate {
  readonly client: Client;
  readonly organizationId: string;
  readonly getAuth: () => Auth | null;
}

// Only self-service email signups are code-gated. Server/admin-initiated user
// creation (the seed, or a future admin "add user") flows through other paths.
const SIGNUP_PATH = "/sign-up/email";

let warnedInsecureTrustedOrigin = false;

// ---------------------------------------------------------------------------
// The guard in front of every Better Auth route: see ./route-policy.ts for the
// policy of each. It also runs for this server's own `auth.api.*` calls.
//
// This runs BEFORE the bearer and api-key plugins' hooks, so `ctx` carries no
// session yet for those credentials; it is resolved through `auth.api` instead.
// ---------------------------------------------------------------------------

const impersonationDisabled = () =>
  new APIError("FORBIDDEN", { message: "Impersonation is not available on this instance" });

interface AuthRouteContext {
  /** The route's pattern (`/oauth2/callback/:providerId`), not the URL. */
  readonly path: string;
  /** Set for a request from outside; absent on this server's own calls. */
  readonly request?: Request | undefined;
  readonly headers?: Headers | undefined;
  readonly body?: unknown;
}

const decodeIssuedCode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      userId: Schema.optional(Schema.NullOr(Schema.String)),
      requireConsent: Schema.optional(Schema.NullOr(Schema.Boolean)),
    }),
  ),
);

/**
 * Whose credentials a `grant` request would issue, or `null` when it names no
 * grant we know (the route then refuses it itself). Covers every credential those
 * routes accept: a refresh token, an authorization code and a device code. An
 * authorization code whose approval is still open is `"unapproved"`, and a
 * credential that is not text is `"malformed"`.
 */
const grantSubject = async (
  auth: Auth,
  path: string,
  body: unknown,
): Promise<{ readonly userId: string } | "unapproved" | "malformed" | null> => {
  const subject = (userId: string | null | undefined) => (userId ? { userId } : null);
  const fields: Record<string, unknown> =
    body instanceof FormData
      ? Object.fromEntries(body.entries())
      : typeof body === "object" && body !== null
        ? { ...body }
        : {};
  const { adapter, internalAdapter } = await auth.$context;
  if (path === "/device/token") {
    if (typeof fields.device_code !== "string") return null;
    const device = await adapter.findOne<{ readonly userId?: string | null }>({
      model: "deviceCode",
      where: [{ field: "deviceCode", value: fields.device_code }],
    });
    return subject(device?.userId);
  }
  // The route picks its branch from `grant_type`, so read them the same way.
  if (fields.grant_type === "refresh_token") {
    if (fields.refresh_token === undefined) return null;
    if (typeof fields.refresh_token !== "string") return "malformed";
    const token = await adapter.findOne<{ readonly userId?: string | null }>({
      model: "oauthAccessToken",
      where: [{ field: "refreshToken", value: fields.refresh_token }],
    });
    return subject(token?.userId);
  }
  if (fields.code === undefined) return null;
  if (typeof fields.code !== "string") return "malformed";
  const issued = await internalAdapter.findVerificationValue(fields.code);
  if (!issued) return null;
  return Option.match(decodeIssuedCode(issued.value), {
    onNone: () => null,
    onSome: (code) => (code.requireConsent ? "unapproved" : subject(code.userId)),
  });
};

/** Whose MCP connection an approval or refusal decides, `null` when it names none. */
const consentOwner = async (auth: Auth, body: unknown): Promise<string | null> => {
  const code =
    typeof body === "object" && body !== null && "consent_code" in body ? body.consent_code : null;
  if (typeof code !== "string") return null;
  const issued = await (await auth.$context).internalAdapter.findVerificationValue(code);
  if (!issued) return null;
  return Option.match(decodeIssuedCode(issued.value), {
    onNone: () => null,
    onSome: (open) => open.userId ?? null,
  });
};

/** Who sent the invitation being accepted. */
const invitationInviter = async (auth: Auth, body: unknown): Promise<string | null> => {
  const id =
    typeof body === "object" && body !== null && "invitationId" in body ? body.invitationId : null;
  if (typeof id !== "string") return null;
  const { adapter } = await auth.$context;
  const invitation = await adapter.findOne<{ readonly inviterId: string }>({
    model: "invitation",
    where: [{ field: "id", value: id }],
  });
  return invitation?.inviterId ?? null;
};

/* oxlint-disable executor/no-try-catch-or-throw -- boundary: a Better Auth hook rejects a request by throwing APIError */
const guardAuthRoute = async (
  ctx: AuthRouteContext,
  getOrganizationId: () => string,
  gate: SignupGate | undefined,
): Promise<void> => {
  const { path } = ctx;
  const policy = Object.hasOwn(ROUTE_POLICIES, path) ? ROUTE_POLICIES[path] : undefined;
  if (path === "/admin/impersonate-user") throw impersonationDisabled();
  if (policy === undefined || policy === "off" || (policy === "server" && ctx.request)) {
    throw new APIError("NOT_FOUND");
  }
  const auth = gate?.getAuth();
  // The seed's server-side calls carry no headers.
  if (!auth || !ctx.headers) return;
  const ref = { auth, organizationId: getOrganizationId() };
  const read = async <A>(effect: Effect.Effect<A, unknown>): Promise<A> => {
    const result = await Effect.runPromise(
      effect.pipe(
        Effect.map((value) => ({ value })),
        Effect.catch(() => Effect.succeed(null)),
      ),
    );
    if (!result) throw new APIError("SERVICE_UNAVAILABLE", { message: ACCESS_UNAVAILABLE_MESSAGE });
    return result.value;
  };

  if (policy === "open" || policy === "server") return;
  if (policy === "grant") {
    const grant = await read(Effect.tryPromise(() => grantSubject(auth, path, ctx.body)));
    if (grant === null) return;
    if (grant === "malformed") {
      throw new APIError("BAD_REQUEST", { error: "invalid_request" });
    }
    if (grant === "unapproved") {
      throw new APIError("UNAUTHORIZED", {
        error: "invalid_grant",
        error_description: "This connection has not been approved",
      });
    }
    if ((await read(resolveInstanceMembership(ref, grant.userId))) === null) {
      throw new APIError("UNAUTHORIZED", {
        error: path === "/device/token" ? "access_denied" : "invalid_grant",
        error_description: NOT_A_MEMBER_MESSAGE,
      });
    }
    return;
  }

  const session = await read(resolveAnySession(ref, ctx.headers));
  if (session && isImpersonation(session.session)) throw new APIError("UNAUTHORIZED");
  if (!session) {
    if (policy === "memberOrAnonymous") return;
    throw new APIError("UNAUTHORIZED");
  }
  if (path === "/organization/accept-invitation") {
    const inviterId = await read(Effect.tryPromise(() => invitationInviter(auth, ctx.body)));
    if (inviterId !== null && (await read(resolveInstanceMembership(ref, inviterId))) !== "admin") {
      throw new APIError("FORBIDDEN", { message: "This invitation is no longer valid" });
    }
    if ((await read(resolveInstanceMembership(ref, session.user.id))) !== null) {
      throw new APIError("BAD_REQUEST", { message: "You are already a member" });
    }
  }
  if (policy === "session") return;
  const role = await read(resolveInstanceMembership(ref, session.user.id));
  if (role === null) throw new APIError("FORBIDDEN", { message: NOT_A_MEMBER_MESSAGE });
  if (path === "/oauth2/consent") {
    const owner = await read(Effect.tryPromise(() => consentOwner(auth, ctx.body)));
    if (owner !== session.user.id) {
      throw new APIError("UNAUTHORIZED", {
        error: "invalid_request",
        error_description: "Invalid code",
      });
    }
  }
  if (policy === "admin" && role !== "admin") {
    throw new APIError("FORBIDDEN", { message: "Only an organization admin can do this" });
  }
};
/* oxlint-enable executor/no-try-catch-or-throw */

// ---------------------------------------------------------------------------
// Better Auth instance over the SAME libSQL CONNECTION as the FumaDB executor
// tables ("one connection, two schema regions").
//
// Schema-at-boot: passing `{ dialect: new LibsqlDialect({ client }), type:
// "sqlite" }` makes Better Auth's createKyselyAdapter take its `"dialect" in db`
// branch (no native dep, no bun:sqlite); `runMigrations()` creates the auth
// tables idempotently. `makeAuthOptions` is the single source of truth so the
// migrator and runtime instance never drift.
//
// CRITICAL: LibsqlDialect is handed SelfHostDb's EXISTING `@libsql/client` (the
// `{ client }` config branch), NOT a fresh `{ url }` connection. This is the
// crux of the self-host data-loss fix: libSQL connections each manage their own
// `-wal`/`-shm`, and when Better Auth opened a SECOND connection to the same
// file (`{ url }`), its open unlinked SelfHostDb's `-wal`/`-shm` and created new
// ones — orphaning SelfHostDb onto a now-deleted WAL inode. Every executor-core
// write (integrations, connections, tools) then landed in that deleted inode
// and vanished on the next restart, while Better Auth's own writes (on the live
// WAL) survived — the "reconnected account, zero tools" bug, reproducing even
// after the throwaway-bootstrap-instance fix because the LONG-LIVED auth
// connection unlinked it just the same. Sharing one client means one WAL: no
// unlink, and SelfHostDb's foreign_keys/WAL/busy_timeout PRAGMAs now cover auth
// queries too (same connection). `{ client }` sets closeClient=false, so the
// dialect never closes the handle — SelfHostDb owns the file lifecycle and
// closes its client at shutdown. NEVER call .destroy() during normal operation.
//
// We build exactly ONE auth instance, held for the process lifetime. An earlier
// design also built a throwaway "bootstrap" instance (discarded mid-boot); that
// is gone too — the org id is late-bound the same way the signup gate's
// `getAuth` already is, so no second instance is ever needed.
//
// `satisfies BetterAuthOptions` (not a return annotation) keeps the literal
// plugin tuple so `betterAuth` infers the plugin-augmented `auth.api` and
// session/user shapes (activeOrganizationId, role, createUser, ...).
// ---------------------------------------------------------------------------

const makeAuthOptions = (client: Client, getOrganizationId: () => string, gate?: SignupGate) => {
  const config = loadConfig();
  // A `Secure` session cookie is never sent back over plain HTTP, so an HTTP
  // alias can sign in and then look signed out on every later request. Drop the
  // attribute when ANY trusted origin is HTTP. This is not a new relaxation for
  // the common cases: Better Auth already infers `useSecureCookies` from the
  // baseURL scheme, so an all-HTTPS instance still gets `true` and the plain
  // `http://localhost` default still gets `false`. It only changes the mixed
  // case an operator opts into with EXECUTOR_TRUSTED_ORIGINS.
  const hasInsecureTrustedOrigin = config.trustedOrigins.some((origin) =>
    origin.startsWith("http://"),
  );
  // Warn only for that mixed case. An HTTP-only instance (local dev, a LAN
  // deploy) never had Secure cookies to lose, and warning there would fire on
  // every default boot.
  const downgradesCanonicalCookies =
    hasInsecureTrustedOrigin && config.webBaseUrl.startsWith("https://");
  if (downgradesCanonicalCookies && !warnedInsecureTrustedOrigin) {
    warnedInsecureTrustedOrigin = true;
    console.warn(
      "[executor] EXECUTOR_TRUSTED_ORIGINS contains an http:// origin, so session cookies drop the Secure attribute for every origin — including the https:// canonical URL. Use https:// aliases to keep session cookies transport-secure.",
    );
  }
  // Always resolved (generated + persisted when no env is set); this guards only
  // an explicitly-set env secret that is too weak.
  const secret = config.authSecret;
  if (secret.length < 32) {
    // oxlint-disable-next-line executor/no-try-catch-or-throw, executor/no-error-constructor -- boundary: a multi-user auth server must not boot with a weak session secret
    throw new Error("BETTER_AUTH_SECRET (or AUTH_SECRET), if set, must be at least 32 characters");
  }
  return {
    // Hand Better Auth the SAME libSQL client SelfHostDb already opened — NOT a
    // fresh `{ url }` connection. `{ client }` makes LibsqlDialect adopt the
    // existing handle (closeClient=false, so SelfHostDb keeps ownership). One
    // connection means one WAL: see the header comment for why a second
    // connection is the self-host data-loss bug.
    //
    // The cast bridges a dependency skew: @libsql/kysely-libsql pins an older
    // @libsql/core (0.8) than @libsql/client (0.17), so the two `Client` types
    // differ — only in `.sync()` (embedded-replica replication, unused here).
    // The dialect calls execute/batch/transaction/close, which are identical
    // across both versions, so sharing the 0.17 client is sound at runtime.
    database: {
      // oxlint-disable-next-line executor/no-double-cast -- boundary: the two @libsql/core versions' Client types are structurally identical for the calls the dialect makes (see above); no schema/decode applies to a native client handle.
      dialect: new LibsqlDialect({ client } as unknown as LibsqlDialectConfig),
      type: "sqlite" as const,
    },
    secret,
    // The canonical browser Origin is config.webBaseUrl; explicitly configured
    // aliases may also send cookie-authenticated requests. CLI/MCP bearer
    // requests carry no Origin and are unaffected. We deliberately do NOT derive
    // either value from the request `Host`: matching the ecosystem (Windmill
    // `BASE_URL`, n8n `WEBHOOK_URL`), a pinned origin keeps host-header injection
    // out of OAuth redirects and links. Additional trusted origins affect only
    // Better Auth's request validation; generated links and OAuth callbacks stay
    // pinned to config.webBaseUrl.
    baseURL: config.webBaseUrl,
    trustedOrigins: [...config.trustedOrigins],
    advanced: { useSecureCookies: !hasInsecureTrustedOrigin },
    // Better Auth's own limiter is on in production and off in development.
    // Only an explicit opt-out is passed through, so that environment default
    // stays in charge everywhere else.
    ...(config.authRateLimit ? {} : { rateLimit: { enabled: false } }),
    emailAndPassword: { enabled: true },
    // `apiKey` issues long-lived personal keys (the API-keys page). With
    // `enableSessionForAPIKeys`, presenting a key resolves to its owner's
    // session — so a key works as a Bearer token for the API + MCP endpoint.
    //
    // `mcp()` adds the MCP OAuth Authorization Server: dynamic client
    // registration + authorize + token under /api/auth/mcp/*, the discovery
    // docs, and `getMcpSession` (opaque-bearer validation). It WRAPS
    // oidcProvider — do NOT also add oidcProvider. The two root well-known docs
    // are re-emitted by the shared envelope (MCP clients probe the origin root,
    // not the /api/auth basePath).
    plugins: [
      // SINGLE-ORG INSTANCE, ENFORCED. `allowUserToCreateOrganization: false`
      // closes `POST /api/auth/organization/create` to every session. Left at
      // its default (true) it was the first step of a privilege escalation: any
      // invited member could create an organization of their own, become its
      // `owner` (the creator role), get it set as their active org, and then
      // pass an admin gate that resolved the caller's role from
      // `session.activeOrganizationId` — reading the whole instance's user
      // directory and minting themselves a durable `role: "admin"` invite code.
      // The load-bearing fix is `admin/require-admin.ts`, which authorizes
      // against THIS instance's org id instead of the session's; this flag is
      // defense in depth, and is also just true of the product — self-host
      // serves exactly one organization, so a second one is never legitimate.
      //
      // The bootstrap seed is unaffected: `seed.ts` calls `createOrganization`
      // with `userId` and NO session, which better-auth 1.6.12 treats as
      // `isSystemAction` and short-circuits past the `canCreateOrg` check
      // (`plugins/organization/routes/crud-org.mjs` — verified against the
      // installed build, and covered by every node test here, all of which boot
      // through that path).
      //
      // `membershipLimit`: Better Auth's default is 100, and it refuses to add
      // the next member AFTER creating their account. Without a membership that
      // person has no access, so self-host sets no practical limit.
      organization({ allowUserToCreateOrganization: false, membershipLimit: 1_000_000 }),
      admin(),
      apiKey({ enableSessionForAPIKeys: true, rateLimit: { enabled: false } }),
      bearer(),
      // RFC 8628 device authorization, the CLI `executor login` flow. Registers
      // /device/code + /device/token + the approval endpoints; the issued token
      // is an opaque session that `bearer()` (above) accepts as `Authorization:
      // Bearer` on the /api/* plane. `validateClient` is left unset, so any
      // client_id is accepted (the CLI presents "executor-cli"). `verificationUri`
      // is the page the user opens to confirm the code — the self-host app serves
      // it at /device (this is also the Better Auth default; pinned for clarity).
      deviceAuthorization({ verificationUri: "/device" }),
      // The operator-configured SSO provider (see config.ts), spoken over plain
      // OIDC discovery so Google, Okta, Entra, or any compliant IdP slots in —
      // and so tests can point it at an emulated IdP. The domain gate below is
      // what admits or refuses the users this creates; enabling the provider
      // alone never opens registration. Always in the plugin tuple (an empty
      // provider list serves no routes that match) so the inferred `auth.api`
      // shape doesn't depend on the environment.
      genericOAuth({ config: config.sso ? [ssoProviderConfig(config.sso)] : [] }),
      // `consentPage` makes the MCP authorize flow redirect to a human approval
      // screen instead of auto-issuing a code — but ONLY when the request
      // carries `prompt=consent`. MCP clients don't send that, so the self-host
      // serving layer injects it on every authorize (see resolveAuthProviders'
      // force-mcp-consent shim); together they force an approval step for every
      // connecting client. The page itself is the SPA route `/mcp-consent`.
      // `loginPage` in oidcConfig is required by the type but the mcp() plugin
      // overrides it with the top-level one; `consentPage` is what we're after.
      mcp({
        loginPage: "/login",
        oidcConfig: { loginPage: "/login", consentPage: "/mcp-consent" },
      }),
    ],
    hooks: { before: createAuthMiddleware((ctx) => guardAuthRoute(ctx, getOrganizationId, gate)) },
    databaseHooks: {
      session: {
        create: {
          // Single-org instance: pin every session to the one organization. This
          // is a default scope, NOT a grant: whether the user is still a member
          // is decided per request (see ./membership.ts). The org id is
          // read late (the seed resolves it AFTER this instance is built — see
          // buildBetterAuth); no session is created during the seed, so the
          // empty initial value is never observed.
          before: async (session: Record<string, unknown>) => {
            // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: a Better Auth create hook rejects by throwing APIError
            if (isImpersonation(session)) throw impersonationDisabled();
            return { data: { ...session, activeOrganizationId: getOrganizationId() } };
          },
        },
      },
      // The signup gate. First-run: an org with ZERO members is unclaimed, so
      // the first signup is admitted ungated and becomes the owner. After that,
      // `before` rejects a signup without a valid, unused, unexpired invite code
      // and `after` makes the new user a real `member` + burns the code.
      ...(gate
        ? {
            user: {
              create: {
                before: async (user, context) => {
                  if (context?.path !== SIGNUP_PATH) {
                    // SSO sign-ups arrive on an OAuth callback path; the
                    // verified-domain allowlist gates them in place of an
                    // invite code. Server-side creation (the seed, admin
                    // add-user) passes.
                    const sso = config.sso;
                    if (
                      isOAuthCallback(context?.path) &&
                      !(sso !== undefined && isAdmitted(sso, user))
                    ) {
                      // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: a Better Auth create hook rejects a request by throwing APIError
                      throw new APIError("FORBIDDEN", {
                        message: sso
                          ? `Sign-ups are restricted to verified ${sso.allowedDomains.map((d) => `@${d}`).join(", ")} accounts.`
                          : "SSO sign-up is not enabled on this instance.",
                      });
                    }
                    return;
                  }
                  if (await orgHasNoMembers(gate)) return; // first user claims the org
                  const code = inviteCodeFrom(context);
                  if (!code) {
                    // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: a Better Auth create hook rejects a request by throwing APIError
                    throw new APIError("FORBIDDEN", {
                      message: "An invite code is required to sign up.",
                    });
                  }
                  if (!(await findRedeemableCode(gate.client, gate.organizationId, code))) {
                    // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: a Better Auth create hook rejects a request by throwing APIError
                    throw new APIError("FORBIDDEN", {
                      message: "That invite code is invalid, already used, or expired.",
                    });
                  }
                },
                after: async (user, context) => {
                  const auth = gate.getAuth();
                  if (!auth) return;
                  const isSignUp = context?.path === SIGNUP_PATH;
                  const sso = config.sso;
                  const isSso =
                    isOAuthCallback(context?.path) && sso !== undefined && isAdmitted(sso, user);
                  // Server-side creation is left alone: the seed manages its own
                  // membership.
                  if (!isSignUp && !isSso) return;
                  const joined = isSignUp
                    ? await joinBySignUp(gate, auth, user, inviteCodeFrom(context))
                    : await joinBySso(gate, auth, user);
                  if (joined === "joined") return;
                  // Nobody gets an account without a membership: they could not
                  // use it, nor sign up again with a new invite.
                  const { internalAdapter } = await auth.$context;
                  await internalAdapter.deleteUser(user.id);
                  // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: a Better Auth create hook rejects a request by throwing APIError
                  throw joined === "refused"
                    ? new APIError("FORBIDDEN", {
                        message: "That invite code is invalid, already used, or expired.",
                      })
                    : new APIError("SERVICE_UNAVAILABLE", {
                        message: "Sign-up could not be completed. Try again.",
                      });
                },
              },
            },
          }
        : {}),
    },
  } satisfies BetterAuthOptions;
};

type JoinOutcome = "joined" | "refused" | "failed";

/**
 * Give a new email sign-up its membership. Better Auth runs `create.after` once
 * the whole sign-up has run, INCLUDING when a later step of it failed, so first
 * make sure there is a working account to give it to.
 */
const joinBySignUp = async (
  gate: SignupGate,
  auth: Auth,
  user: { readonly id: string; readonly email: string },
  code: string | undefined,
): Promise<JoinOutcome> => {
  // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: Promise-based Better Auth hook; any failure must roll the account back
  try {
    const { internalAdapter } = await auth.$context;
    const accounts = await internalAdapter.findAccounts(user.id);
    const sessions = await internalAdapter.listSessions(user.id);
    if (accounts.length === 0 || sessions.length === 0) return "failed";
    // First user into an empty org becomes its owner (no code).
    if (await claimUnownedOrganization(gate.client, gate.organizationId, user.id)) return "joined";
    if (code === undefined) return "refused";
    const redeemed = await redeemInviteCode(gate.client, gate.organizationId, code, {
      usedBy: user.id,
      usedByEmail: user.email,
    });
    return redeemed ? "joined" : "refused";
  } catch {
    return "failed";
  }
};

/** An admitted SSO user joins as a member, as an invite redemption would do. */
const joinBySso = async (
  gate: SignupGate,
  auth: Auth,
  user: { readonly id: string },
): Promise<JoinOutcome> => {
  // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: Promise-based Better Auth hook; any failure must roll the account back
  try {
    await auth.api.addMember({
      body: { userId: user.id, role: "member", organizationId: gate.organizationId },
    });
    return "joined";
  } catch {
    return "failed";
  }
};

// The invite code rides on the signup request body (`{ name, email, password,
// inviteCode }`); Better Auth reads the body loosely, so a non-schema field
// survives to the create hook's endpoint context.
const inviteCodeFrom = (context: { body?: unknown }): string | undefined => {
  const body = context.body;
  if (body && typeof body === "object" && "inviteCode" in body) {
    const code = (body as { inviteCode?: unknown }).inviteCode;
    if (typeof code === "string" && code.trim().length > 0) return code;
  }
  return undefined;
};

// Count org members via Better Auth's OWN adapter. Now that auth shares
// SelfHostDb's libSQL client (one connection), this no longer guards against a
// cross-connection snapshot lag — that lag is gone with the second connection.
// It stays the canonical read because the adapter already models the `member`
// table and the count gates the first-run claim; reading through it keeps the
// gate logic next to the writes.
export const countOrgMembers = (auth: Auth, organizationId: string): Promise<number> =>
  auth.$context.then(({ adapter }) =>
    adapter.count({ model: "member", where: [{ field: "organizationId", value: organizationId }] }),
  );

// True when the single org has no members yet — the unclaimed first-run state.
const orgHasNoMembers = async (gate: SignupGate): Promise<boolean> => {
  const auth = gate.getAuth();
  if (!auth) return true;
  return (await countOrgMembers(auth, gate.organizationId)) === 0;
};

const createAuthInstance = (client: Client, getOrganizationId: () => string, gate?: SignupGate) =>
  betterAuth(makeAuthOptions(client, getOrganizationId, gate));

export type Auth = ReturnType<typeof createAuthInstance>;

export interface BetterAuthHandle {
  readonly auth: Auth;
  readonly organizationId: string;
  readonly organizationName: string;
  /** URL slug for org-prefixed console paths (`/<slug>/policies`). */
  readonly organizationSlug: string;
  readonly handler: (request: Request) => Promise<Response>;
}

export class BetterAuth extends Context.Service<BetterAuth, BetterAuthHandle>()(
  "@executor-js/host-selfhost/BetterAuth",
) {}

/**
 * Self-host has no impersonation. End sessions an older version created, and log
 * each one, because the row is its only record.
 */
const dropImpersonationSessions = async (client: Client): Promise<void> => {
  const { rows } = await client.execute(
    `DELETE FROM session WHERE "impersonatedBy" IS NOT NULL
     RETURNING "userId", "impersonatedBy", "createdAt"`,
  );
  for (const row of rows) {
    console.warn(
      `[executor] Ended an impersonation session: user ${row.impersonatedBy} acted as user ${row.userId} from ${row.createdAt}. API keys and MCP sign-ins made during it belong to ${row.userId} and still work; see the 1.6.12 release notes.`,
    );
  }
};

/**
 * Build the single Better Auth instance: migrate, seed the org+admin, and pin
 * the resolved org id into the (late-bound) session hook and signup gate.
 * runMigrations and the seed are idempotent, so this is safe on every boot.
 *
 * One instance, not two: the org id the session-pin and gate need isn't known
 * until the seed creates the org, but both read it lazily (a ref, like the
 * gate's `getAuth`), so there's no need for a throwaway bootstrap instance —
 * and so no second libSQL connection to be GC-closed mid-boot and unlink the
 * shared WAL (see the header comment; that was the self-host data-loss bug).
 *
 * The gate is active during the seed, but its hooks only act on the
 * `/sign-up/email` path — the seed's admin `createUser`/`createOrganization`
 * pass straight through, exactly as the old gate-free bootstrap instance did.
 *
 * `client` is SelfHostDb's libSQL connection. Better Auth's LibsqlDialect is
 * built on this SAME client (not a fresh `{ url }` one — see the header
 * comment's data-loss note), so auth tables and executor tables share one
 * connection and one WAL. The seed also uses it directly for its two
 * idempotency reads against the auth tables Better Auth just migrated.
 */
export const buildBetterAuth = async (client: Client): Promise<BetterAuthHandle> => {
  const config = loadConfig();

  // The org id is resolved by the seed below, AFTER this instance is built; the
  // session-pin hook and the gate read it through these late-bound accessors
  // (no session is created during the seed, so the empty initial id is never
  // observed). `getAuth` resolves to this very instance, so the gate's `after`
  // hook can call `auth.api.addMember` once a code is redeemed.
  let auth: Auth | null = null;
  const orgRef = { id: "" };
  const gate: SignupGate = {
    client,
    get organizationId() {
      return orgRef.id;
    },
    getAuth: () => auth,
  };

  auth = createAuthInstance(client, () => orgRef.id, gate);
  // `runMigrations()` flows through the LibsqlDialect and is idempotent.
  await (await auth.$context).runMigrations();
  await ensureInviteCodeTable(client);
  await ensureOneMembershipPerUser(client);
  await dropImpersonationSessions(client);
  const { organizationId, organizationName } = await seedOrgAndAdmin(auth, client, config);
  orgRef.id = organizationId;

  return {
    auth,
    organizationId,
    organizationName,
    organizationSlug: config.orgSlug,
    handler: auth.handler,
  };
};
