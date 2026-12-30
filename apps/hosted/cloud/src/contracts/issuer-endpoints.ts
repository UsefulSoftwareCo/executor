/**
 * The sign-in endpoints Cloud publishes on its issuer's origin. The issuer
 * (`https://executor.sh/api/auth`) is on another host than the browser origin that runs Better
 * Auth, and some MCP clients (Conductor) refuse authorization-server metadata whose endpoints are
 * not on the issuer's origin. The issuer host answers each of these: the authorization endpoint
 * redirects to the same path and query on the browser origin, where the sign-in session lives;
 * the others are answered there directly.
 */
export const issuerAuthorizationPath = "/api/auth/oauth2/authorize";

export const issuerBackChannelPaths = [
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/introspect",
  "/api/auth/oauth2/revoke",
  "/api/auth/oauth2/device-authorization",
] as const;

const issuerPaths: ReadonlySet<string> = new Set([
  issuerAuthorizationPath,
  ...issuerBackChannelPaths,
]);

/**
 * RFC 8414 metadata with every endpoint the issuer host answers moved onto the issuer's origin.
 * Other members, and endpoints on any other origin or path, are unchanged.
 */
export const endpointsOnIssuerOrigin = (
  metadata: object,
  hosts: { readonly browser: string; readonly issuer: string },
): Record<string, unknown> => {
  const browser = new URL(hosts.browser).origin;
  const issuer = new URL(hosts.issuer).origin;
  return Object.fromEntries(
    Object.entries(metadata).map(([key, value]) => {
      if (!key.endsWith("_endpoint") || typeof value !== "string") return [key, value];
      const url = URL.parse(value);
      if (url === null || url.origin !== browser || !issuerPaths.has(url.pathname))
        return [key, value];
      return [key, `${issuer}${url.pathname}${url.search}`];
    }),
  );
};
