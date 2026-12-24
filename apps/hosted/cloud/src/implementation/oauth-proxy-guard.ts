import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { symmetricDecrypt } from "better-auth/crypto";
import { redirectTarget } from "@executor-js/utils/redirect-target";

const completionPaths = new Set(["/callback/:id/oauth-proxy", "/oauth-proxy-callback"]);

const redirectFields = ["callbackURL", "errorURL", "newUserURL"] as const;

const badState = (message: string) => new APIError("BAD_REQUEST", { message });

export const isProxyStatePackage = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  "isOAuthProxy" in value &&
  Boolean(value.isOAuthProxy) &&
  "state" in value &&
  Boolean(value.state) &&
  "stateCookie" in value &&
  Boolean(value.stateCookie);

const usableTarget = (value: unknown, base: string, field: string): URL => {
  const target = redirectTarget(value, base);
  if (target === null) throw badState(`OAuth proxy ${field} is not a usable redirect.`);
  return target;
};

export const proxyRedirectOrigins = (stateData: unknown, own: string): ReadonlyArray<string> => {
  if (typeof stateData !== "object" || stateData === null)
    throw badState("OAuth proxy state is missing its redirect.");
  const state = stateData as Record<string, unknown>;
  const callback = usableTarget(state["callbackURL"], own, "callbackURL");
  const origins = new Set<string>();
  for (const field of redirectFields) {
    const value = state[field];
    if (value === undefined || value === null) continue;
    origins.add(usableTarget(value, own, field).origin);
  }
  const nested = callback.searchParams.get("callbackURL");
  if (nested !== null && nested.length > 0)
    origins.add(usableTarget(nested, callback.origin, "nested callbackURL").origin);
  return [...origins];
};

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

// external: Better Auth does not export its derivePurposeKey, so this repeats the derivation.
const purposeKey = async (secret: string, purpose: string) => {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", text.encode(secret), "HKDF", false, [
    "deriveBits",
  ]);
  return hex(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: text.encode("better-auth:oauth-encryption:v1"),
        info: text.encode(`better-auth:${purpose}:v1`),
      },
      key,
      256,
    ),
  );
};

// external: Better Auth's generateState makes 32-character states; proxy packages are longer.
const ownStateLength = 32;

const proxiedRedirectOrigins = async (
  secret: string,
  state: unknown,
  own: string,
): Promise<ReadonlyArray<string> | undefined> => {
  if (typeof state !== "string" || state.length <= ownStateLength) return undefined;
  let statePackage: unknown;
  try {
    const key = await purposeKey(secret, "oauth-proxy-package");
    statePackage = JSON.parse(await symmetricDecrypt({ key, data: state }));
  } catch {
    throw badState("OAuth proxy state cannot be read.");
  }
  if (!isProxyStatePackage(statePackage)) throw badState("OAuth proxy state cannot be read.");
  const stateCookie = (statePackage as { stateCookie: unknown }).stateCookie;
  if (typeof stateCookie !== "string") throw badState("OAuth proxy state cannot be read.");
  let stateData: unknown;
  try {
    const key = await purposeKey(secret, "oauth-proxy-state");
    stateData = JSON.parse(await symmetricDecrypt({ key, data: stateCookie }));
  } catch {
    throw badState("OAuth proxy state cannot be read.");
  }
  return proxyRedirectOrigins(stateData, own);
};

export const oauthProxyProductionGuard = (secret: string) =>
  ({
    id: "executor-oauth-proxy-production-guard",
    hooks: {
      before: [
        {
          matcher: (context) => context.path !== undefined && completionPaths.has(context.path),
          handler: createAuthMiddleware(async () => {
            throw new APIError("NOT_FOUND");
          }),
        },
        {
          matcher: (context) => context.path === "/callback/:id",
          handler: createAuthMiddleware(async (context) => {
            const own = new URL(context.context.baseURL).origin;
            const origins = await proxiedRedirectOrigins(
              secret,
              context.query?.state ?? context.body?.state,
              own,
            );
            if (origins === undefined) return;
            for (const origin of origins)
              if (origin !== own && !context.context.isTrustedOrigin(origin))
                throw new APIError("FORBIDDEN", {
                  message: "OAuth proxy redirect target is not a trusted origin.",
                });
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

export const oauthProxyLocationGuard = () =>
  ({
    id: "executor-oauth-proxy-location-guard",
    hooks: {
      after: [
        {
          matcher: (context) =>
            context.path === "/callback/:id" ||
            (context.path !== undefined && completionPaths.has(context.path)),
          handler: createAuthMiddleware(async (context) => {
            const location = context.context.responseHeaders?.get("location");
            if (location === null || location === undefined) return;
            const own = new URL(context.context.baseURL).origin;
            const target = redirectTarget(location, own);
            if (
              target !== null &&
              (target.origin === own || context.context.isTrustedOrigin(target.origin))
            )
              return;
            context.setHeader("location", "/");
            throw new APIError("FORBIDDEN", {
              message: "OAuth redirect target is not a trusted origin.",
            });
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;
