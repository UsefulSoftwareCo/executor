import { Context, Effect, Option, Result, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { appGrant } from "@executor-js/apps-host/mcp-grants";
import {
  GrantForbidden,
  restrictMcpBackend,
  appMcpAddress,
  appMcpPath,
  grantAuthorization,
  mcpResource,
  mcpResourceMetadataUrl,
  passThroughNarrowing,
  requestResourceOrigin,
  type McpApp,
} from "@executor-js/mcp-auth";
import { eventsHandler, refusedMcpRequest, type McpBackend } from "@executor-js/mcp";
import type { AppEventsAnswer } from "@executor-js/apps-host/events-answer";
import { CurrentMcpGrant, CurrentMcpSession, McpBackendExtension } from "../contracts/mcp.ts";
import { HostedBackground, HostedExecutor } from "../contracts/executor.ts";
import { hostedMcpBackend } from "./mcp.ts";
import { AppId } from "@executor-js/sdk/core";
import { GroupDatabase } from "../contracts/groups.ts";
import { CurrentPolicy } from "../contracts/authorization.ts";
import { CurrentUserId } from "../contracts/auth.ts";
import { McpAuthentication, type McpAccess } from "../contracts/mcp.ts";
import { CurrentOrganization, OrganizationReference } from "../contracts/organization.ts";
import { recordAuthFailure } from "./auth-telemetry.ts";
import { authorizeApp } from "./authorization.ts";
import { BearerHashes } from "./bearer-access.ts";
import { patGrantOf } from "./mcp-oauth.ts";
import { requireAppAccess } from "./resource-policy.ts";

export interface HostedPassThrough<R> {
  (input: {
    readonly app: McpApp;
    readonly access: McpAccess;
    readonly request: Request;
    readonly allows: (app: string) => string | undefined;
    readonly admit: (app: string) => Effect.Effect<void, Error>;
    readonly events: AppEventsAnswer;
  }): Effect.Effect<Response, never, R>;
}

const refusal = (status: number, error: string, message: string) =>
  HttpServerResponse.jsonUnsafe({ error, message }, { status });

export const passThroughAdmission = (access: McpAccess) => (app: string) =>
  Effect.gen(function* () {
    yield* authorizeApp(AppId.make(app));
    yield* requireAppAccess(AppId.make(app), "use");
  }).pipe(
    Effect.asVoid,
    Effect.catchTag("StorageError", (error) => Effect.die(error)),
    Effect.provideService(CurrentOrganization, access.access),
    Effect.provideService(CurrentPolicy, grantAuthorization(access.grant.policy)),
    Effect.provideService(CurrentUserId, access.userId),
  );

export const hostedMcpPassThrough = <R>(pass: HostedPassThrough<R>) =>
  Effect.gen(function* () {
    const auth = yield* McpAuthentication;
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined && request.headers.origin !== auth.origin)
      return yield* Effect.as(
        recordAuthFailure("origin_mismatch"),
        HttpServerResponse.empty({ status: 403 }),
      );
    const url = new URL(request.url, auth.origin);
    const path = appMcpPath(url.pathname);
    if (path === undefined)
      return refusal(404, "AppNotFound", "This address names no app Executor could have.");
    const organization =
      path.organization === undefined
        ? undefined
        : Option.getOrUndefined(
            Schema.decodeUnknownOption(OrganizationReference)(
              decodeURIComponent(path.organization),
            ),
          );
    if (path.organization !== undefined && organization === undefined)
      return refusal(404, "AppNotFound", "This address names no organization.");
    const challenge = HttpServerResponse.empty({
      status: 401,
      headers: {
        "www-authenticate": `Bearer resource_metadata="${mcpResourceMetadataUrl(requestResourceOrigin(auth.resourceOrigins.mcp, request.headers.host), appMcpAddress(path.app))}", scope="mcp offline_access"`,
      },
    });
    const hashes = new Map<string, string>();
    const authenticated = yield* Effect.result(
      auth.authenticate(new Headers(request.headers), undefined, organization),
    ).pipe(Effect.provideService(BearerHashes, hashes));
    if (Result.isFailure(authenticated))
      return authenticated.failure._tag === "McpUnauthorized"
        ? challenge
        : yield* refusedMcpRequest(authenticated.failure);
    const access = authenticated.success;
    const target = access.grant.target;
    if (target.kind !== "mcp")
      return yield* refusedMcpRequest(new GrantForbidden({ refusal: { reason: "api" } }));
    const groups = yield* GroupDatabase;
    if (Option.isNone(patGrantOf(access.grant.id))) {
      if (target.app !== path.app) return challenge;
      const bound = yield* appGrant(access.grant.id).pipe(
        Effect.provideService(SqlClient.SqlClient, yield* groups),
        Effect.orDie,
      );
      const live = bound !== undefined && bound.live && bound.app === path.app;
      if (!live) return challenge;
    }
    const web = yield* HttpServerRequest.toWeb(request);
    const services = (yield* Effect.context<HostedExecutor | GroupDatabase>()).pipe(
      Context.pick(HostedExecutor, GroupDatabase),
      Context.add(HostedBackground, yield* HostedBackground),
      Context.add(McpBackendExtension, yield* McpBackendExtension),
    );
    const backend = hostedMcpBackend.pipe(
      Effect.provideService(CurrentOrganization, access.access),
      Effect.provideService(CurrentPolicy, grantAuthorization(access.grant.policy)),
      Effect.provideService(CurrentUserId, access.userId),
      Effect.provideService(CurrentMcpGrant, access.grant.id),
      Effect.provideService(CurrentMcpSession, undefined),
      Effect.map((made) =>
        restrictMcpBackend<Error, never>(made as McpBackend<Error>, Effect.succeed(access.grant)),
      ),
      Effect.provideContext(services),
      Effect.orDie,
    );
    const events: AppEventsAnswer = {
      subscribe: (params) =>
        Effect.flatMap(backend, (made) => eventsHandler(made).subscribe(params)),
      unsubscribe: (params) =>
        Effect.flatMap(backend, (made) => eventsHandler(made).unsubscribe(params)),
    };
    const response = yield* pass({
      events,
      app: path.app,
      access,
      request: web,
      allows: (app) => passThroughNarrowing(access.grant.policy, app, path.app),
      admit: (app) =>
        passThroughAdmission(access)(app).pipe(Effect.provideService(GroupDatabase, groups)),
    });
    return HttpServerResponse.fromWeb(response);
  }).pipe(Effect.map(HttpServerResponse.setHeader("cache-control", "no-store")));

const metadataPrefix = "/.well-known/oauth-protected-resource";

export const mcpAppProtectedResource = Effect.gen(function* () {
  const { issuer, resourceOrigins } = yield* McpAuthentication;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const resourceOrigin = requestResourceOrigin(resourceOrigins.mcp, request.headers.host);
  const pathname = new URL(request.url, resourceOrigin).pathname;
  const path = pathname.startsWith(metadataPrefix)
    ? appMcpPath(pathname.slice(metadataPrefix.length))
    : undefined;
  if (path === undefined || path.organization !== undefined)
    return HttpServerResponse.empty({ status: 404 });
  return HttpServerResponse.jsonUnsafe(
    {
      resource: mcpResource(resourceOrigin, appMcpAddress(path.app)),
      authorization_servers: [issuer],
      scopes_supported: ["mcp", "offline_access"],
      bearer_methods_supported: ["header"],
      resource_name: `Executor: ${path.app}`,
    },
    { headers: { "cache-control": "no-store" } },
  );
});
