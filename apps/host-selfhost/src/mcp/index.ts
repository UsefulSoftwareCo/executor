import { Effect, Layer } from "effect";

import { IdentityProvider } from "@executor-js/api/server";
import type {
  McpAuthProvider,
  McpErrorReporter,
  McpSessionStore,
  Principal,
} from "@executor-js/host-mcp";

import { BetterAuth, type BetterAuthHandle } from "../auth/better-auth";
import {
  ACCESS_UNAVAILABLE_MESSAGE,
  NOT_A_MEMBER_MESSAGE,
  resolveCallerSession,
  resolveInstanceMembership,
  type CallerSession,
  type InstanceOrgRole,
} from "../auth/membership";
import type { SelfHostDbHandle } from "../db/self-host-db";
import type { SelfHostConfig } from "../config";
import { selfHostMcpAuth } from "./auth";
import {
  makeSelfHostMcpSessionStore,
  selfHostMcpReporter,
  selfHostMcpSessions,
} from "./session-store";

export { selfHostMcpAuth } from "./auth";
export {
  makeSelfHostMcpSessionStore,
  selfHostMcpReporter,
  selfHostMcpSessions,
  McpEngineBuildError,
} from "./session-store";

// ---------------------------------------------------------------------------
// The self-host MCP serving seams, fed to `ExecutorApp.make`'s `mcp` group.
//
// `ExecutorApp.make` mounts the shared, provider-neutral MCP serving envelope
// from @executor-js/host-mcp (the two root OAuth discovery docs + the multi-user
// /mcp endpoint, top-level per the ecosystem convention). The envelope does its
// own auth + session handling and is mounted OUTSIDE the API's execution
// middleware, like /api/auth.
//
// Self-host provides the TWO envelope seams plus an error-reporter override:
//   - McpAuthProvider  -> `selfHostMcpAuth` (Better Auth mcp() OAuth). It still
//                         requires `IdentityProvider`, which `make` provides from
//                         the resolved identity seam.
//   - McpSessionStore  -> `selfHostMcpSessions`: in-process Map. The store owns
//                         dispatch (create + forward + ownership) and builds its
//                         engine internally over the shared SelfHostDb.
//   - McpErrorReporter -> `selfHostMcpReporter`: route 500 defects through the
//                         host's console capture.
//
// The OAuth endpoints (/api/auth/mcp/{register,authorize,token}) stay on the
// Better Auth handler mounted at /api/auth — not in the envelope.
// ---------------------------------------------------------------------------

export interface SelfHostMcpSeams {
  /** Resolve a request to an MCP `AuthOutcome` + declare the discovery routes. */
  readonly auth: Layer.Layer<McpAuthProvider, never, IdentityProvider>;
  /** The in-process session store seam (dispatch + lifetime). */
  readonly sessions: Layer.Layer<McpSessionStore>;
  /** Route 500 defects through the host's console `ErrorCapture`. */
  readonly reporter: Layer.Layer<McpErrorReporter>;
  /**
   * The browser-approval HTTP handler, mounted by the app at
   * `/api/mcp-sessions/*`: a session-cookie-gated web handler that serves the
   * paused-execution detail (GET) and records the human's decision (POST
   * `/resume`) for the console approval page. Browser elicitation mode only.
   */
  readonly approvalHandler: (request: Request) => Promise<Response>;
  /** Dispose all live in-process MCP sessions at shutdown (not a seam). */
  readonly close: () => Promise<void>;
}

const jsonResponse = (value: unknown, status: number): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

const parseRoles = (role: string | null | undefined): ReadonlyArray<string> =>
  (role ?? "user")
    .split(",")
    .map((r) => r.trim())
    .filter((r) => r.length > 0);

const principalFromSession = (
  resolved: CallerSession,
  betterAuth: BetterAuthHandle,
  orgRole: InstanceOrgRole,
): Principal => ({
  accountId: resolved.user.id,
  organizationId: betterAuth.organizationId,
  organizationName: betterAuth.organizationName,
  email: resolved.user.email,
  name: resolved.user.name ?? null,
  avatarUrl: resolved.user.image ?? null,
  roles: parseRoles(resolved.user.role ?? null),
  orgRoleModel: "organization" as const,
  orgRole,
});

/**
 * Gate the browser-approval endpoints behind a valid Better Auth session (the
 * console page calls them with the user's cookie) held by a current member, then delegate to the
 * in-process store's paused/resume handlers with the resolved principal so the
 * store can enforce MCP session ownership before exposing or recording a
 * browser-approval decision.
 */
const makeApprovalHandler =
  (
    store: ReturnType<typeof makeSelfHostMcpSessionStore>,
    betterAuth: BetterAuthHandle,
  ): ((request: Request) => Promise<Response>) =>
  async (request) => {
    // Only a current member may read or decide a paused execution.
    const caller = await Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* resolveCallerSession(betterAuth, request.headers);
        if (!session) return "unauthorized" as const;
        const membership = yield* resolveInstanceMembership(betterAuth, session.user.id);
        return membership === null ? ("forbidden" as const) : { session, membership };
      }).pipe(Effect.catchTag("AccessUnavailable", () => Effect.succeed("unavailable" as const))),
    );
    if (caller === "unauthorized") return jsonResponse({ error: "Unauthorized" }, 401);
    if (caller === "forbidden") return jsonResponse({ error: NOT_A_MEMBER_MESSAGE }, 403);
    if (caller === "unavailable") return jsonResponse({ error: ACCESS_UNAVAILABLE_MESSAGE }, 503);
    const principal = principalFromSession(caller.session, betterAuth, caller.membership);

    return (
      (await store.handlePausedRequest(request, principal)) ??
      (await store.handleApprovalRequest(request, principal)) ??
      jsonResponse({ error: "Not found" }, 404)
    );
  };

/**
 * Build the self-host MCP serving seams over the long-lived DB handle. The auth
 * seam is `selfHostMcpAuth` (Better Auth mcp() OAuth), with the Better Auth
 * instance provided; it still requires `IdentityProvider` from the resolved
 * identity seam. Returns the three seam Layers plus the `close()` lifetime hook
 * the app wires into shutdown.
 *
 * Takes the already-resolved `SelfHostConfig` rather than reading it here: the
 * app loads it once at boot, and `loadConfig()` refuses to boot on a malformed
 * operator knob, so calling it from a seam factory would both hide an env read
 * behind construction and move that failure off the boot path.
 */
export const makeSelfHostMcpSeams = (
  dbHandle: SelfHostDbHandle,
  betterAuth: BetterAuthHandle,
  config: SelfHostConfig,
): SelfHostMcpSeams => {
  // The pinned public origin keeps browser-approval URLs reachable behind a
  // reverse proxy (not the internal 127.0.0.1 bind from the request URL).
  const sessionStore = makeSelfHostMcpSessionStore(
    dbHandle,
    config.webBaseUrl,
    config.mcpSessionIdleTtlMs,
  );
  const auth: Layer.Layer<McpAuthProvider, never, IdentityProvider> = selfHostMcpAuth.pipe(
    Layer.provide(Layer.succeed(BetterAuth)(betterAuth)),
  );
  return {
    auth,
    sessions: selfHostMcpSessions(sessionStore),
    reporter: selfHostMcpReporter,
    approvalHandler: makeApprovalHandler(sessionStore, betterAuth),
    close: sessionStore.close,
  };
};
