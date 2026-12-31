import { deviceAccounts } from "./device-accounts.ts";
import { sessionDeletion } from "./session-deletion.ts";
import type { ImpersonationPolicy } from "./impersonation-policy.ts";
import { endImpersonations, guardImpersonation, type SessionObserver } from "./impersonation.ts";
import { apiKeys, apiKeyManagement } from "./api-keys.ts";
import { requestAuthentication } from "./batch-authentication.ts";
import { recordNoSession, recordSessionCredential, refuse } from "./auth-telemetry.ts";
import {
  CurrentUsage,
  isReadMethod,
  observeProductOperation,
  traceProductRead,
} from "../contracts/product-analytics.ts";
import { RequireOrganization } from "../contracts/organization.ts";
import { explicitOrganizationAuth } from "./organization-auth.ts";
import { mcpOAuthPlugins, type GrantObservers } from "./mcp-oauth.ts";
import type { ResourceOrigins } from "@executor-js/mcp-auth";
import { refuseUntrustedRedirects } from "./auth-redirects.ts";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { viewerChangedHeader, viewerHeader } from "@executor-js/dashboard-start/document-api";
import { admin } from "better-auth/plugins/admin";
import { Config, ErrorReporter, Effect, Layer, Schema } from "effect";
import { HttpUrl } from "@executor-js/sdk/core";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  SessionAuthentication,
  AuthenticationUnavailable,
  CurrentPrincipal,
  CurrentUserId,
  Forbidden,
  Principal,
  RequireBrowserSession,
  Unauthorized,
} from "../contracts/auth.ts";

export const authSettings = Config.all({
  url: Config.String("BETTER_AUTH_URL"),
  secret: Config.Redacted("BETTER_AUTH_SECRET"),
  oauthRedirectUri: Config.String("EXECUTOR_OAUTH_CALLBACK_URL").pipe(Config.option),
}).pipe(
  Effect.flatMap(
    Schema.decodeUnknownEffect(
      Schema.Struct({
        url: Schema.String.check(
          Schema.makeFilter(
            (value) => {
              try {
                const url = new URL(value);
                return (
                  (url.protocol === "http:" || url.protocol === "https:") && url.origin === value
                );
              } catch {
                return false;
              }
            },
            { message: "BETTER_AUTH_URL must be an HTTP(S) origin without a trailing slash" },
          ),
        ),
        secret: Schema.Redacted(Schema.String.check(Schema.isMinLength(32))),
        oauthRedirectUri: Schema.Option(HttpUrl),
      }),
    ),
  ),
);

// external: Better Auth runs this hook before plugins, including OAuth consent grant creation.
const beforeAuth = (impersonation: ImpersonationPolicy, observer: SessionObserver) =>
  createAuthMiddleware(async (ctx) => {
    refuseUntrustedRedirects(ctx);
    await guardImpersonation(ctx, impersonation, observer.onSessionFound);
    const viewer = ctx.request?.headers.get(viewerHeader);
    if (viewer !== null && viewer !== undefined) {
      const session = await getSessionFromCtx(ctx, {
        disableCookieCache: true,
        disableRefresh: true,
      });
      if (session?.user.id !== viewer)
        throw new APIError(
          "FORBIDDEN",
          { code: "VIEWER_CHANGED", message: "Your signed-in account changed. Reload this page." },
          { [viewerChangedHeader]: "1" },
        );
    }
    await apiKeyManagement(ctx);
  });

export const authOptions = (
  settings: Pick<Effect.Success<typeof authSettings>, "url" | "oauthRedirectUri"> & {
    readonly resourceOrigins: ResourceOrigins;
    readonly issuer: string;
    readonly impersonation: ImpersonationPolicy;
  },
  ipAddressHeaders: string[],
  observers: GrantObservers & SessionObserver = {},
) =>
  ({
    appName: "Executor",
    baseURL: settings.url,
    basePath: "/api/auth",
    trustedOrigins: [settings.url],
    emailAndPassword: { enabled: false },
    account: { encryptOAuthTokens: true },
    onAPIError: { errorURL: `${settings.url}/login` },
    plugins: [
      sessionDeletion,
      admin(),
      endImpersonations,
      explicitOrganizationAuth,
      deviceAccounts,
      apiKeys,
      ...mcpOAuthPlugins({
        origin: settings.url,
        resourceOrigins: settings.resourceOrigins,
        issuer: settings.issuer,
        ...observers,
      }),
    ],
    hooks: { before: beforeAuth(settings.impersonation, observers) },
    session: { cookieCache: { enabled: false }, freshAge: 0 },
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: { "/get-session": false, "/organization/list": false },
    },
    advanced: {
      cookiePrefix: "executor-hosted",
      ipAddress: { ipAddressHeaders },
      database: { joins: true },
    },
  }) satisfies BetterAuthOptions;

export const sessionPrincipal = (
  session: {
    readonly user: { readonly id: string; readonly name: string };
    readonly session: { readonly id: string; readonly impersonatedBy?: string | null | undefined };
  } | null,
  headers: Headers,
) => {
  const viewer = headers.get(viewerHeader);
  if (viewer !== null && viewer !== session?.user.id)
    return HttpEffect.appendPreResponseHandler((_request, response) =>
      Effect.succeed(HttpServerResponse.setHeader(response, viewerChangedHeader, "1")),
    ).pipe(Effect.as(null));
  return session === null
    ? Effect.succeed(null)
    : Schema.decodeUnknownEffect(Principal)({
        userId: session.user.id,
        sessionId: session.session.id,
        name: session.user.name,
        ...(typeof session.session.impersonatedBy === "string"
          ? { impersonatedBy: session.session.impersonatedBy }
          : {}),
      }).pipe(Effect.mapError(() => new AuthenticationUnavailable()));
};

export const requireBrowserSessionLive = Layer.effect(
  RequireBrowserSession,
  Effect.gen(function* () {
    const auth = yield* SessionAuthentication;
    return (response, { endpoint, group }) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.headers.authorization !== undefined)
          return yield* refuse("bearer_not_allowed", new Unauthorized());
        if (
          request.method !== "GET" &&
          request.method !== "HEAD" &&
          request.headers.origin !== auth.origin
        ) {
          return yield* refuse("origin_mismatch", new Forbidden());
        }
        const identity = yield* requestAuthentication(auth);
        const headers = new Headers(request.headers);
        const principal = yield* identity.current(headers);
        if (principal === null)
          return yield* Effect.andThen(recordNoSession(headers), Effect.fail(new Unauthorized()));
        yield* recordSessionCredential(principal);
        const operation = {
          area: group.identifier,
          operation: endpoint.identifier,
          method: endpoint.method,
        };
        const tracked = endpoint.middlewares.has(RequireOrganization)
          ? response
          : isReadMethod(endpoint.method)
            ? traceProductRead(operation, response)
            : observeProductOperation(operation, response, (result) => ({
                status_code: result.status,
                ok: result.status < 400,
                outcome: result.status < 400 ? "success" : "failure",
              }));
        return (yield* tracked.pipe(
          Effect.tapCause(ErrorReporter.report),
          Effect.provideService(CurrentPrincipal, principal),
          Effect.provideService(CurrentUserId, principal.userId),
          Effect.provideService(CurrentUsage, { source: "dashboard" }),
        )).pipe(HttpServerResponse.setHeader("cache-control", "no-store"));
      });
  }),
);
