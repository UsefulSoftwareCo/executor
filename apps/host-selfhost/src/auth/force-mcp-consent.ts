// Force a human approval screen on every MCP OAuth connection.
//
// Better Auth's MCP authorize endpoint only shows the consent page when the
// request carries `prompt=consent` (it otherwise auto-issues an authorization
// code — see better-auth/plugins/mcp/authorize). MCP clients don't send that,
// so a connecting client would be granted a token with no human approval. This
// wraps Better Auth's web handler and sets the `prompt` of every
// `GET /api/auth/mcp/authorize` to `consent`, so — paired with
// `oidcConfig.consentPage` — every connect is gated on the approval screen.
//
// Pure + Effect-free; the wrapper is a plain Request -> Request transform so it
// composes with whatever serves the Better Auth handler (prod + vite dev both
// mount the same handler).

const AUTHORIZE_PATH = "/api/auth/mcp/authorize";
const CONSENT_PAGE = "/mcp-consent";

/**
 * Return the MCP-authorize request with `prompt=consent` as its only prompt, or
 * the original request unchanged when it isn't an MCP authorize call.
 */
export const withForcedMcpConsent = (request: Request): Request => {
  if (request.method !== "GET") return request;
  const url = new URL(request.url);
  if (url.pathname !== AUTHORIZE_PATH) return request;
  url.searchParams.set("prompt", "consent");
  return new Request(url, request);
};

// Better Auth keeps an interrupted authorize request and an open approval in
// these cookies. Here the login page resumes through the authorize URL
// (./return-to) and the approval page names its request, so neither is read.
const FLOW_COOKIES = new Set(["oidc_login_prompt", "oidc_consent_prompt"]);

/**
 * Return the request without Better Auth's MCP flow cookies. It is built from
 * its parts: on Bun 1.3, `new Request(request)` never ends when the body comes
 * from a Node stream.
 */
export const withoutMcpFlowCookies = (request: Request): Request => {
  const cookies = (request.headers.get("cookie") ?? "").split(";");
  const kept = cookies.filter((cookie) => !FLOW_COOKIES.has(cookie.split("=", 1)[0]!.trim()));
  if (kept.length === cookies.length) return request;
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  if (kept.length > 0) headers.set("cookie", kept.join(";").trim());
  const { body, method, signal, url } = request;
  // `duplex` is required for a stream, and TypeScript's DOM types lack it.
  const init: RequestInit & { duplex?: "half" } = { method, headers, signal };
  if (body !== null) Object.assign(init, { body, duplex: "half" });
  return new Request(url, init);
};

/**
 * If `location` is Better Auth's redirect to the consent page carrying a
 * `client_id` but no `client_name`, return that client id (so the caller can
 * look up the registered name and enrich the redirect). Otherwise null.
 * Better Auth's authorize only puts the opaque `client_id` on the consent
 * redirect; the registered name makes the approval screen legible.
 */
export const consentRedirectClientId = (location: string | null): string | null => {
  if (!location) return null;
  const url = new URL(location, "http://host.internal");
  if (url.pathname !== CONSENT_PAGE) return null;
  if (url.searchParams.get("client_name")) return null;
  return url.searchParams.get("client_id");
};

/** Append `client_name` to a consent-page redirect URL (path + query only). */
export const withClientName = (location: string, clientName: string): string => {
  const url = new URL(location, "http://host.internal");
  url.searchParams.set("client_name", clientName);
  return `${url.pathname}${url.search}`;
};
