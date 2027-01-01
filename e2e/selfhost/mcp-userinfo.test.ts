// Selfhost-only: a proxy holding an MCP OAuth access token can ask the
// advertised userinfo endpoint who the token belongs to. The endpoint returns
// only `sub` for a live token, refuses invalid tokens, and leaves the old
// get-session route private.
import { expect } from "@effect/vitest";
import { Effect } from "effect";

import { scenario } from "../src/scenario";
import { Mcp, Target } from "../src/services";

const json = async <A>(response: Response): Promise<A> => (await response.json()) as A;

scenario(
  "Selfhost · MCP userinfo resolves a live MCP token to only its user",
  { timeout: 60_000 },
  Effect.gen(function* () {
    const target = yield* Target;
    const mcp = yield* Mcp;
    const identity = yield* target.newIdentity();
    const email = identity.credentials?.email;
    if (!email) return yield* Effect.die("selfhost identity has no email");
    const token = yield* mcp.mintBearer(email);

    const metadataResponse = yield* Effect.promise(() =>
      fetch(new URL("/.well-known/oauth-authorization-server", target.baseUrl)),
    );
    expect(metadataResponse.status).toBe(200);
    const metadata = yield* Effect.promise(() =>
      json<{ readonly userinfo_endpoint?: string }>(metadataResponse),
    );
    expect(metadata.userinfo_endpoint).toBe(`${target.baseUrl}/api/auth/mcp/userinfo`);

    const meResponse = yield* Effect.promise(() =>
      fetch(new URL("/api/account/me", target.baseUrl), { headers: identity.headers }),
    );
    expect(meResponse.status).toBe(200);
    const me = yield* Effect.promise(() =>
      json<{ readonly user: { readonly id: string } }>(meResponse),
    );

    const info = yield* Effect.promise(() =>
      fetch(new URL("/api/auth/mcp/userinfo", target.baseUrl), {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(info.status).toBe(200);
    expect(info.headers.get("cache-control")).toContain("no-store");
    const body = yield* Effect.promise(() => json<Record<string, unknown>>(info));
    expect(body).toEqual({ sub: me.user.id });
    expect(Object.keys(body)).toEqual(["sub"]);

    const invalid = yield* Effect.promise(() =>
      fetch(new URL("/api/auth/mcp/userinfo", target.baseUrl), {
        headers: { authorization: "Bearer not-a-token" },
      }),
    );
    expect(invalid.status).toBe(401);

    const old = yield* Effect.promise(() =>
      fetch(new URL("/api/auth/mcp/get-session", target.baseUrl), {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(old.status).toBe(404);
  }),
);
