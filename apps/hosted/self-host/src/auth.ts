import {
  authRequestTooLarge,
  isBodyTooLarge,
  requestBodyLimits,
  toWebWithin,
} from "@executor-js/utils/request-body";
import {
  selfHostAuthOptions,
  selfHostAuthSettings,
  selfHostSsoDiscovery,
} from "./implementation/auth-options.ts";
import { selfHostRegistration, selfHostUserHooks } from "./implementation/registration.ts";
import {
  SelfHostMemberDeparted,
  selfHostMemberDeparture,
} from "./implementation/member-departure.ts";
import { betterAuth } from "better-auth";
import { HostedAppSessions, hostedAppSessions } from "@executor-js/hosted-server/app-ui";
import {
  McpAuthentication,
  McpOAuthServer,
  mcpBrowserGrantError,
  mcpConnectionStore,
  provisionHostedOAuthResources,
  BearerAuthentication,
  apiBearerAccess,
  callerSpanAttributes,
  describeMcpAccess,
  mcpBearerAccess,
  SessionAuthentication,
  AuthenticationUnavailable,
  sessionPrincipal,
  lookupMembership,
  lookupOrganizationSlug,
  lookupOrganization,
  deleteOrganizationRecords,
  deleteUserRecords,
  grantExpiry,
  authEndpointTemplates,
  withExactCookies,
} from "@executor-js/hosted-server";
import { routeTemplates } from "@executor-js/telemetry";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { AuthDatabase } from "./contracts/database.ts";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export const selfHostAuth = Effect.gen(function* () {
  const settings = yield* selfHostAuthSettings;
  const database = yield* AuthDatabase;
  const sql = yield* SqlClient.SqlClient;
  const discovery = yield* selfHostSsoDiscovery(settings);
  const base = selfHostAuthOptions(settings, ["x-executor-client-ip"], discovery);
  const departed = yield* SelfHostMemberDeparted;
  const options = {
    ...base,
    plugins: [
      ...base.plugins,
      selfHostRegistration(settings),
      ...(departed === undefined ? [] : [selfHostMemberDeparture(departed)]),
    ],
    databaseHooks: selfHostUserHooks(settings),
    database,
    secret: Redacted.value(settings.secret),
  };
  const auth = betterAuth(options);
  const context = yield* Effect.tryPromise({
    try: () => auth.$context,
    catch: () => new AuthenticationUnavailable(),
  });
  const origins = {
    origin: settings.url,
    resourceOrigins: settings.resourceOrigins,
    issuer: settings.issuer,
  };
  yield* provisionHostedOAuthResources(origins, context).pipe(
    Effect.mapError(() => new AuthenticationUnavailable()),
  );
  const identity = Layer.succeed(SessionAuthentication, {
    ...origins,
    oauthRedirectUri: Option.getOrUndefined(settings.oauthRedirectUri),
    current: (headers) =>
      Effect.tryPromise({
        try: () =>
          auth.api.getSession({
            headers: withExactCookies(headers),
            query: { disableRefresh: true, disableCookieCache: true },
          }),
        catch: () => new AuthenticationUnavailable(),
      })
        .pipe(Effect.flatMap((session) => sessionPrincipal(session, headers)))
        .pipe(Effect.withSpan("auth.current")),
    organization: (reference) => lookupOrganization(context.adapter, reference),
    organizationSlug: (headers, organizationId) =>
      lookupOrganizationSlug(() =>
        auth.api.getOrganization({ headers: withExactCookies(headers), query: { organizationId } }),
      ).pipe(Effect.withSpan("auth.organizationSlug")),
    membership: (principal, organizationId) =>
      lookupMembership(context.adapter, principal, organizationId).pipe(
        Effect.withSpan("auth.membership"),
      ),
    removeOrganization: (organizationId, deleteRecord) =>
      deleteOrganizationRecords(context.adapter, organizationId, deleteRecord).pipe(
        Effect.withSpan("auth.removeOrganization"),
      ),
    removeUser: (user) =>
      deleteUserRecords(context.adapter, user).pipe(Effect.withSpan("auth.removeUser")),
  });
  const mcpAuthentication = Layer.succeed(McpAuthentication, {
    ...origins,
    authenticate: (headers, named, organization) =>
      mcpBearerAccess(origins, { headers, ...named, organization }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.tap(({ access, userId }) =>
          Effect.annotateCurrentSpan(callerSpanAttributes(access.organization, userId)),
        ),
        Effect.withSpan("auth.authenticate"),
      ),
    browserGrant: (headers, id) =>
      Effect.tryPromise({
        try: () =>
          auth.api.getMcpBrowserAccess({ headers: withExactCookies(headers), body: { id } }),
        catch: mcpBrowserGrantError,
      }),
    describe: (access) =>
      describeMcpAccess(access).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
  });
  const mcpOAuthServer = Layer.succeed(McpOAuthServer, {
    metadata: Effect.tryPromise({
      try: () => auth.api.getOAuthServerConfig(),
      catch: () => new AuthenticationUnavailable(),
    }),
    connections: mcpConnectionStore((run) =>
      Effect.tryPromise({ try: () => run(auth.api), catch: (cause) => cause }),
    ),
  });
  const mcpIdentity = Layer.merge(mcpAuthentication, mcpOAuthServer);
  const apiIdentity = Layer.succeed(BearerAuthentication, {
    ...origins,
    authenticate: (headers, organization, options) =>
      apiBearerAccess(origins, {
        headers,
        organization,
        desktop: options?.desktop,
        tools: options?.tools,
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.tap(({ access, userId }) =>
          Effect.annotateCurrentSpan(callerSpanAttributes(access.organization, userId)),
        ),
        Effect.withSpan("auth.authenticate"),
      ),
  });
  const routes = routeTemplates(authEndpointTemplates(auth.api));
  const handler = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const incoming = yield* toWebWithin(requestBodyLimits.auth);
    yield* routes.record(new URL(incoming.url).pathname);
    const web = new Request(incoming, { headers: withExactCookies(new Headers(incoming.headers)) });
    web.headers.delete("x-executor-client-ip");
    if (Option.isSome(request.remoteAddress))
      web.headers.set("x-executor-client-ip", request.remoteAddress.value);
    const response = yield* Effect.tryPromise({
      try: () => auth.handler(web),
      catch: () => new AuthenticationUnavailable(),
    });
    return HttpServerResponse.fromWeb(response).pipe(
      HttpServerResponse.setHeader("cache-control", "no-store"),
    );
  }).pipe(
    Effect.catchTag("AuthenticationUnavailable", () =>
      Effect.succeed(HttpServerResponse.empty({ status: 503 })),
    ),
    Effect.catchIf(isBodyTooLarge, () => Effect.succeed(authRequestTooLarge())),
  );
  const appSessions = Layer.succeed(
    HostedAppSessions,
    hostedAppSessions(context, globalThis.crypto),
  );
  return {
    identity,
    mcpIdentity,
    apiIdentity,
    appSessions,
    agentGrants: grantExpiry((run) =>
      Effect.tryPromise({ try: () => run(auth.api), catch: (cause) => cause }),
    ),
    origin: settings.url,
    handler,
  };
});

export class SelfHostAuth extends Context.Service<
  SelfHostAuth,
  Effect.Success<typeof selfHostAuth>
>()("self-host/Auth") {}
