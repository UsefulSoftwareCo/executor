import type { AuthorizationPolicy } from "@executor-js/authorization";
import type { BridgeAuth, BridgeAuthRefusal } from "@executor-js/browser-bridge/effect";
import { Effect, Option, Schema } from "effect";
import { Cookies } from "effect/http";
import type { SqlClient } from "effect/sql";
import { BearerAuthentication, SessionAuthentication, type Principal } from "../contracts/auth.ts";
import { LastOrganization, lastOrganizationCookie } from "../contracts/browser.ts";
import { OrganizationReference } from "../contracts/organization.ts";

export const LIMITED_GRANT_REFUSAL: BridgeAuthRefusal = {
  status: 403,
  code: "limited_grant",
  error: "Browser control requires full access (All apps). Sign in again and grant full access.",
};

export const FORBIDDEN_REFUSAL: BridgeAuthRefusal = {
  status: 403,
  code: "forbidden",
  error:
    "This credential does not have access to this organization's browser channel. Pass X-Executor-Organization or use a key pinned to one organization.",
};

export const HOSTED_BROWSER_UNAUTHORIZED_MESSAGE =
  "browser bridge requires a full-access credential (Authorization: Bearer …); a browser session cookie is not accepted";

export type HostedBrowserAuth = BridgeAuth & {
  readonly limited: boolean;
  readonly credentialRef?: string;
};

export const browserChannelAuth = (value: {
  readonly userId: string;
  readonly access: { readonly organization: string };
  readonly policy: AuthorizationPolicy;
  readonly key?: { readonly id: string };
  readonly grant?: { readonly id: string };
}): HostedBrowserAuth => {
  if (value.policy.actions.kind !== "all" || value.policy.tools.kind !== "all") {
    return { principal: null, limited: true, refusal: LIMITED_GRANT_REFUSAL };
  }
  const credentialRef =
    value.key !== undefined
      ? `key:${value.key.id}`
      : value.grant !== undefined
        ? `grant:${value.grant.id}`
        : undefined;
  return {
    principal: {
      userId: value.userId,
      organizationId: value.access.organization,
    },
    limited: false,
    ...(credentialRef !== undefined ? { credentialRef } : {}),
  };
};

export type BrowserCredentialState = "active" | "inactive" | "unavailable";

export const browserCredentialState = (
  sql: SqlClient.SqlClient,
  credentialRef: string,
  userId: string,
  organizationId: string,
): Effect.Effect<BrowserCredentialState> =>
  Effect.gen(function* () {
    const memberRows = yield* sql`select 1
      from member m
      where m."userId" = ${userId}
        and m."organizationId" = ${organizationId}
        and not exists (
          select 1 from hosted_organization_removal r where r.organization_id = m."organizationId"
        )
      limit 1`;
    if (memberRows.length === 0) return "inactive";
    if (credentialRef.startsWith("key:")) {
      const keyId = credentialRef.slice("key:".length);
      if (keyId.length === 0) return "inactive";
      const keyRows = yield* sql`select 1
        from apikey k
        where k.id = ${keyId}
          and k."referenceId" = ${userId}
          and k.enabled is not false
          and k.remaining is null
          and (k."expiresAt" is null or k."expiresAt" > now())
        limit 1`;
      return keyRows.length > 0 ? "active" : "inactive";
    }
    if (credentialRef.startsWith("grant:")) {
      const grantId = credentialRef.slice("grant:".length);
      if (grantId.length === 0) return "inactive";
      const grantRows = yield* sql`select 1
        from "mcpGrant" g
        left join "oauthClient" c on c."clientId" = g."clientId"
        where g.id = ${grantId}
          and g."userId" = ${userId}
          and g.resource = ${organizationId}
          and g.revoked is false
          and c."clientId" is not null
          and c."clientDiscoveryId" is null
          and c.disabled is not true
        limit 1`;
      return grantRows.length > 0 ? "active" : "inactive";
    }
    return "inactive";
  }).pipe(Effect.catch(() => Effect.succeed("unavailable" as const)));

export const presentedBearerSettlesThePage = (auth: {
  readonly limited: boolean;
  readonly principal: { readonly userId: string } | null;
  readonly refusal?: BridgeAuthRefusal;
}): boolean => auth.limited || auth.principal !== null || auth.refusal !== undefined;

export const rejectedBrowserAuth = {
  principal: null,
  unavailable: false,
  limited: false,
} as const;

export const forbiddenBrowserAuth = {
  principal: null,
  unavailable: false,
  limited: true,
  refusal: FORBIDDEN_REFUSAL,
} as const;

export const unavailableBrowserAuth = {
  principal: null,
  unavailable: true,
  limited: false,
} as const;

export const normalizeChannelAuth = (value: HostedBrowserAuth): HostedBrowserAuth =>
  value.unavailable === true ? unavailableBrowserAuth : value;

export const dashboardBrowserPrincipal = (
  request: Request,
  viewer: Principal,
): Effect.Effect<BridgeAuth, never, SessionAuthentication> =>
  Effect.gen(function* () {
    const url = new URL(request.url);
    const isSessionsPath =
      url.pathname === "/browsers/sessions" || url.pathname.startsWith("/browsers/sessions/");
    if (!isSessionsPath) {
      return { principal: { userId: viewer.userId } };
    }
    const query = url.searchParams.get("organization");
    const reference =
      query === null
        ? undefined
        : Option.getOrUndefined(Schema.decodeUnknownOption(OrganizationReference)(query));
    if (reference === undefined) {
      return { principal: null, refusal: FORBIDDEN_REFUSAL };
    }
    const auth = yield* SessionAuthentication;
    const found = yield* auth.organization(reference).pipe(
      Effect.catchTags({
        OrganizationForbidden: () => Effect.succeed(null),
        AuthenticationUnavailable: () => Effect.succeed("unavailable" as const),
      }),
    );
    if (found === "unavailable") return unavailableBrowserAuth;
    if (found === null) return { principal: null, refusal: FORBIDDEN_REFUSAL };
    const membership = yield* auth.membership(viewer, found.id).pipe(
      Effect.catchTags({
        OrganizationForbidden: () => Effect.succeed(null),
        AuthenticationUnavailable: () => Effect.succeed("unavailable" as const),
      }),
    );
    if (membership === "unavailable") return unavailableBrowserAuth;
    if (membership === null) return { principal: null, refusal: FORBIDDEN_REFUSAL };
    return { principal: { userId: viewer.userId, organizationId: found.id } };
  });

export const browserDashboard = (request: Request, principal: { readonly userId: string } | null) =>
  Effect.gen(function* () {
    const url = new URL(request.url);
    if (url.pathname !== "/browsers") return null;
    if (principal === null) return "/login?redirect=%2Fbrowsers";
    const host = request.headers.get("host") ?? "";
    let cookieName: string;
    try {
      cookieName = lastOrganizationCookie(host);
    } catch {
      return null;
    }
    const saved = Cookies.parseHeader(request.headers.get("cookie") ?? "")[cookieName];
    if (saved === undefined) return null;
    const memory = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.fromJsonString(LastOrganization))(saved),
    );
    if (memory === undefined || memory.user !== principal.userId) return null;
    const auth = yield* SessionAuthentication;
    const slug = yield* auth.organizationSlug(request.headers, memory.organization).pipe(
      Effect.catchTags({
        AuthenticationUnavailable: () => Effect.succeed(null),
        OrganizationForbidden: () => Effect.succeed(null),
      }),
    );
    return slug === null ? null : `/org/${encodeURIComponent(slug)}/browsers`;
  });

export const isBrowserMcpRequest = (method: string, pathname: string): boolean =>
  method === "POST" &&
  (pathname === "/api/browser-bridge/mcp" || pathname === "/browser-bridge/mcp");

export const authenticateBrowserBearer = (
  headers: Headers,
  options?: { readonly browserMcp?: boolean },
) =>
  Effect.gen(function* () {
    const api = yield* BearerAuthentication;
    return yield* api
      .authenticate(
        headers,
        undefined,
        options?.browserMcp === true ? { browserMcp: true } : undefined,
      )
      .pipe(
        Effect.map(browserChannelAuth),
        Effect.catchTags({
          Unauthorized: () => Effect.succeed(rejectedBrowserAuth),
          OrganizationForbidden: () => Effect.succeed(forbiddenBrowserAuth),
          AuthenticationUnavailable: () => Effect.succeed(unavailableBrowserAuth),
        }),
      );
  });

export const authenticateBrowserPage = (request: Request) =>
  Effect.gen(function* () {
    const apiAuth = yield* authenticateBrowserBearer(request.headers);
    if (apiAuth.unavailable === true) return unavailableBrowserAuth;
    if (presentedBearerSettlesThePage(apiAuth)) return normalizeChannelAuth(apiAuth);
    const session = yield* SessionAuthentication;
    return yield* session.current(request.headers).pipe(
      Effect.flatMap((viewer) =>
        viewer === null
          ? Effect.succeed(rejectedBrowserAuth)
          : dashboardBrowserPrincipal(request, viewer),
      ),
      Effect.catchTag("AuthenticationUnavailable", () => Effect.succeed(unavailableBrowserAuth)),
    );
  });
