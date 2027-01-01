import { Effect } from "effect";

import type { BetterAuthHandle } from "./better-auth";
import {
  ACCESS_UNAVAILABLE_MESSAGE,
  NOT_A_MEMBER_MESSAGE,
  resolveInstanceMembership,
  resolveMcpTokenUser,
} from "./membership";

export const MCP_USERINFO_PATH = "/api/auth/mcp/userinfo";

const jsonResponse = (value: unknown, status: number): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/**
 * Resolve an MCP OAuth access token to the user it belongs to, for a trusted
 * proxy that needs to forward the request as that user. Only `sub` is returned.
 * A token must be live (getMcpSession does not enforce expiry itself) and its
 * user must still be a member of the instance organization.
 */
export const makeMcpUserinfoHandler =
  (betterAuth: BetterAuthHandle) =>
  async (request: Request): Promise<Response> => {
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const user = yield* resolveMcpTokenUser(betterAuth, request.headers);
        if (!user) return "invalid" as const;
        const membership = yield* resolveInstanceMembership(betterAuth, user.id);
        return membership === null ? ("removed" as const) : { sub: user.id };
      }).pipe(Effect.catchTag("AccessUnavailable", () => Effect.succeed("unavailable" as const))),
    );
    if (outcome === "invalid") return jsonResponse({ error: "invalid_token" }, 401);
    if (outcome === "removed") return jsonResponse({ error: NOT_A_MEMBER_MESSAGE }, 403);
    if (outcome === "unavailable") return jsonResponse({ error: ACCESS_UNAVAILABLE_MESSAGE }, 503);
    return jsonResponse(outcome, 200);
  };
