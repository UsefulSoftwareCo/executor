import {
  GrantId,
  GrantForbidden,
  McpWhoami,
  appMcpAddress,
  mcpResource,
  mcpResourceMetadataUrl,
  passThroughNarrowing,
  grantAuthorization,
  grantRefusal,
  restrictMcpBackend,
  requestedMcpAddress,
  targetedLinks,
  unrecordedRefusal,
  untargetedLinkRefusal,
  type ApprovalMode,
  type Grant,
  type McpAddress,
} from "@executor-js/mcp-auth";
import { Connection } from "@executor-js/mcp-auth/connections";
import { localBearer, localRequest } from "./auth.ts";
import type { ServerConfig } from "../contracts/config.ts";
import { LocalMcpAuthUnavailable, LocalMcpUnauthorized, type LocalMcpOAuth } from "./mcp-oauth.ts";
import {
  eventsHandler,
  makeMcp,
  refusedMcpRequest,
  type McpBackend,
  type McpLimits,
} from "@executor-js/mcp";
import { annotateSkillRead, executorIntro } from "@executor-js/app-templates/executor";
import {
  ElicitationFailed,
  resolveLinkedAccounts,
  type AppId,
  type VersionId,
  type Executor,
  type ToolInvocationOptions,
} from "@executor-js/sdk/core";
import { appVersion, versionRequirementAccounts } from "./app-accounts.ts";
import { localOwner } from "./owners.ts";
import {
  appListOf,
  appsHostBackend,
  appsHostPassThrough,
  appsHostPlane,
} from "@executor-js/apps-host";
import { localAppsHostCalls, localOperator } from "./apps-host.ts";
import { AppSlug } from "@executor-js/sdk/core";
import { SqlClient } from "effect/sql";
import { appGrant } from "@executor-js/apps-host/mcp-grants";
import { Context, Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const grantedBackend = (sql: SqlClient.SqlClient, executor: Executor, principal: string) =>
  ({
    findEventSubscription: (key) => executor.events.find({ ...key, principal }),
    subscribeEvent: ({ key, target, ...input }) =>
      executor.events.subscribe({
        ...input,
        target:
          target.app === null
            ? { owner: localOwner, app: null, event: null }
            : { app: target.app, event: target.event },
        key: { ...key, principal },
        subject: principal,
      }),
    unsubscribeEvent: ({ key }) => executor.events.unsubscribe({ ...key, principal }),
    listSkills: (input, options) => executor.skills.list(input, options),
    bundleSkills: (input, options) => executor.skills.bundle(input, options),
    readSkill: (input) => executor.skills.read(input),
    authorizeElicitation: () => Effect.void,
    listApps: (input = {}) => appListOf(executor)(input),
    listAccounts: (input) =>
      executor.apps.get({ app: input.app }).pipe(
        Effect.flatMap((app) => appVersion(executor, app, input.version)),
        Effect.flatMap((version) => versionRequirementAccounts(sql, executor, version)),
        Effect.map((accounts) => accounts.userLinks),
      ),
    listTools: (input, options) => executor.tools.list(input, options),
    searchableTools: (input, options) => executor.tools.searchable(input, options),
    searchTools: (input) => executor.tools.search(input),
    callTool: (input, options?: ToolInvocationOptions) => executor.tools.call(input, options),
    resumeInvocation: (request, response, options?: ToolInvocationOptions) =>
      executor.tools.resume({ requestId: request.requestId, response }, options),
  }) satisfies McpBackend<Error>;

export const localMcpBackend = <G extends Error>(
  sql: SqlClient.SqlClient,
  executor: Executor,
  principal: string,
  current: Effect.Effect<Grant, G>,
): McpBackend<Error | G | GrantForbidden> => {
  const restricted = restrictMcpBackend<Error, G>(
    grantedBackend(sql, executor, principal),
    current,
  );
  const accounts = (version: Effect.Success<ReturnType<typeof appVersion>>) =>
    Effect.gen(function* () {
      const authority = grantAuthorization((yield* current).policy);
      const { appLinks, userLinks: linked } = yield* versionRequirementAccounts(
        sql,
        executor,
        version,
      );
      const refusal = untargetedLinkRefusal(authority, version.app.id, linked);
      if (refusal !== undefined) return yield* new GrantForbidden({ refusal });
      return yield* resolveLinkedAccounts({
        app: version.app.id,
        version: version.version,
        appLinks,
        userLinks: targetedLinks(authority, version.app.id, linked),
      });
    });
  const resolved = <I extends { readonly app: AppId; readonly version?: VersionId | undefined }>(
    input: I,
    pinned: boolean,
  ) =>
    executor.apps.get({ app: input.app }).pipe(
      Effect.flatMap((app) => appVersion(executor, app, pinned ? input.version : undefined)),
      Effect.flatMap(accounts),
      Effect.map((accounts) => ({ ...input, accounts })),
    );
  const local: McpBackend<Error | G | GrantForbidden> = {
    ...restricted,
    listSkills: (input, options) =>
      resolved(input, true).pipe(Effect.flatMap((input) => restricted.listSkills(input, options))),
    bundleSkills: (input, options) =>
      resolved(input, true).pipe(
        Effect.flatMap((input) => restricted.bundleSkills(input, options)),
      ),
    readSkill: (input) =>
      resolved(input, true).pipe(Effect.flatMap((input) => restricted.readSkill(input))),
    listTools: (input, options) =>
      resolved(input, false).pipe(Effect.flatMap((input) => restricted.listTools(input, options))),
    searchableTools: (input, options) =>
      resolved(input, false).pipe(
        Effect.flatMap((input) => restricted.searchableTools(input, options)),
      ),
    callTool: (input, options) =>
      resolved(input, false).pipe(Effect.flatMap((input) => restricted.callTool(input, options))),
  };
  return appsHostPlane(executor) === undefined
    ? local
    : appsHostBackend(executor, local, localAppsHostCalls(current));
};

export const localMcp = (
  sql: SqlClient.SqlClient,
  executor: Executor,
  limits: McpLimits,
  config: ServerConfig,
  oauth: LocalMcpOAuth,
  appsPlatform: boolean,
) =>
  Effect.gen(function* () {
    const RequestBackend = Context.Reference<McpBackend<Error>>("local/McpBackend", {
      defaultValue: () => ({
        listSkills: () => Effect.fail(new LocalMcpUnauthorized()),
        bundleSkills: () => Effect.fail(new LocalMcpUnauthorized()),
        readSkill: () => Effect.fail(new LocalMcpUnauthorized()),
        listApps: () => Effect.fail(new LocalMcpUnauthorized()),
        listAccounts: () => Effect.fail(new LocalMcpUnauthorized()),
        listTools: () => Effect.fail(new LocalMcpUnauthorized()),
        searchableTools: () => Effect.fail(new LocalMcpUnauthorized()),
        searchTools: () => Effect.fail(new LocalMcpUnauthorized()),
        callTool: () => Effect.fail(new LocalMcpUnauthorized()),
        resumeInvocation: () => Effect.fail(new LocalMcpUnauthorized()),
        authorizeElicitation: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
        findEventSubscription: () => Effect.fail(new LocalMcpUnauthorized()),
        subscribeEvent: () => Effect.fail(new LocalMcpUnauthorized()),
        unsubscribeEvent: () => Effect.fail(new LocalMcpUnauthorized()),
      }),
    });
    const Caller = Context.Reference<string | undefined>("local/McpCaller", {
      defaultValue: () => undefined,
    });
    const caller = Effect.flatMap(Caller, (grant) =>
      grant === undefined
        ? Effect.die("MCP request has no authenticated grant")
        : Effect.succeed(grant),
    );
    const Mode = Context.Reference<ApprovalMode | undefined>("local/McpMode", {
      defaultValue: () => undefined,
    });
    const mode = Effect.flatMap(Mode, (mode) =>
      mode === undefined
        ? Effect.die("MCP request has no authenticated approval mode")
        : Effect.succeed(mode),
    );
    const host = yield* makeMcp({
      browser: {
        url: (address) =>
          Effect.map(caller, (caller) => {
            const url = new URL(`/mcp/approve/${address.requestId}`, oauth.origin);
            url.searchParams.set("sessionId", address.sessionId);
            url.searchParams.set("grantId", caller);
            return url.toString();
          }),
      },
      backend: {
        listSkills: (input, options) =>
          Effect.flatMap(RequestBackend, (b) => b.listSkills(input, options)),
        bundleSkills: (input, options) =>
          Effect.flatMap(RequestBackend, (b) => b.bundleSkills(input, options)),
        readSkill: (input) => Effect.flatMap(RequestBackend, (b) => b.readSkill(input)),
        listApps: (input) => Effect.flatMap(RequestBackend, (b) => b.listApps(input)),
        listAccounts: (input) => Effect.flatMap(RequestBackend, (b) => b.listAccounts(input)),
        listTools: (input, options) =>
          Effect.flatMap(RequestBackend, (b) => b.listTools(input, options)),
        searchableTools: (input, options) =>
          Effect.flatMap(RequestBackend, (b) => b.searchableTools(input, options)),
        searchTools: (input) => Effect.flatMap(RequestBackend, (b) => b.searchTools(input)),
        ...(appsPlatform
          ? {
              eventDefinitions: () =>
                Effect.flatMap(RequestBackend, (b) => b.eventDefinitions?.() ?? Effect.succeed([])),
              describeTool: (
                input: Parameters<NonNullable<McpBackend<Error>["describeTool"]>>[0],
              ) =>
                Effect.flatMap(
                  RequestBackend,
                  (b) => b.describeTool?.(input) ?? Effect.succeed(undefined),
                ),
              acceptsUnlistedTools: (
                app: Parameters<NonNullable<McpBackend<Error>["acceptsUnlistedTools"]>>[0],
              ) =>
                Effect.flatMap(
                  RequestBackend,
                  (b) => b.acceptsUnlistedTools?.(app) ?? Effect.succeed(false),
                ),
            }
          : {}),
        resumeLostQuestion: (caller, requestId) =>
          Effect.flatMap(
            RequestBackend,
            (b) => b.resumeLostQuestion?.(caller, requestId) ?? Effect.succeed(undefined),
          ),
        callTool: (input, options) =>
          Effect.flatMap(RequestBackend, (b) => b.callTool(input, options)),
        resumeInvocation: (request, response, options) =>
          Effect.flatMap(RequestBackend, (b) => b.resumeInvocation(request, response, options)),
        authorizeElicitation: (input) =>
          Effect.flatMap(RequestBackend, (b) => b.authorizeElicitation(input)),
        findEventSubscription: (key) =>
          Effect.flatMap(RequestBackend, (b) => b.findEventSubscription(key)),
        subscribeEvent: (input) => Effect.flatMap(RequestBackend, (b) => b.subscribeEvent(input)),
        unsubscribeEvent: (input) =>
          Effect.flatMap(RequestBackend, (b) => b.unsubscribeEvent(input)),
      },
      caller,
      mode,
      instructions: executorIntro,
      limits,
      annotateSkillRead,
    });
    const authorized = (authorization: string | undefined, headers: Headers, address: McpAddress) =>
      Effect.gen(function* () {
        if (localBearer(config, authorization)) {
          const refusal = unrecordedRefusal(address);
          if (refusal !== undefined) return yield* new GrantForbidden({ refusal });
          return {
            id: GrantId.make("local-administrator"),
            policy: { kind: "all" as const },
            target: { kind: "mcp" as const, mode: address.mode },
          } satisfies Grant;
        }
        const grant = (yield* oauth.authenticate(headers)).grant;
        const refusal = grantRefusal(grant);
        if (refusal !== undefined) return yield* new GrantForbidden({ refusal });
        return grant;
      });
    const refusals = {
      AuthForbidden: refusedMcpRequest,
      GrantForbidden: refusedMcpRequest,
      LocalMcpUnauthorized: () => oauth.challenge,
      LocalMcpAuthUnavailable: refusedMcpRequest,
    } as const;
    const http = Effect.gen(function* () {
      const request = yield* localRequest(config.port, config.browserOrigin);
      const address = requestedMcpAddress(new URL(request.url, oauth.origin));
      if (address === undefined) return oauth.invalidAddress;
      const current = authorized(
        request.headers.authorization,
        new Headers(request.headers),
        address,
      );
      const grant = yield* current;
      const backend = localMcpBackend(sql, executor, grant.id, current);
      return yield* host.http.pipe(
        Effect.provideService(RequestBackend, backend),
        Effect.provideService(Caller, grant.id),
        Effect.provideService(Mode, grant.target.kind === "mcp" ? grant.target.mode : undefined),
      );
    }).pipe(Effect.catchTags(refusals));
    const whoami = Effect.gen(function* () {
      const request = yield* localRequest(config.port, config.browserOrigin);
      const address = requestedMcpAddress(new URL(request.url, oauth.origin));
      if (address === undefined) return oauth.invalidAddress;
      const grant = yield* authorized(
        request.headers.authorization,
        new Headers(request.headers),
        address,
      );
      if (grant.target.kind !== "mcp") return yield* new LocalMcpUnauthorized();
      const target = grant.target;
      const apps = grant.policy.kind === "tools" ? grant.policy.apps.length : 0;
      const connection =
        target.connection === undefined
          ? undefined
          : (yield* oauth.connections.list.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Connection))),
              Effect.mapError(() => new LocalMcpAuthUnavailable()),
            )).find((item) => item.id === target.connection);
      if (target.connection !== undefined && connection === undefined)
        return yield* new LocalMcpUnauthorized();
      return HttpServerResponse.jsonUnsafe(
        Schema.encodeSync(McpWhoami)({
          organization: null,
          access:
            connection !== undefined
              ? { kind: "connection", id: connection.id, name: connection.name, apps }
              : grant.policy.kind === "tools"
                ? { kind: "tools", apps }
                : { kind: "all" },
          mode: target.mode,
        }),
        { headers: { "cache-control": "no-store" } },
      );
    }).pipe(Effect.catchTags(refusals));
    const appsHost = appsHostPlane(executor) !== undefined;
    const passThrough = appsHost ? appsHostPassThrough(executor) : undefined;
    const passThroughResource = (slug: AppSlug) => mcpResource(oauth.origin, appMcpAddress(slug));
    const passThroughMetadataUrl = (slug: AppSlug) =>
      mcpResourceMetadataUrl(oauth.origin, appMcpAddress(slug));
    const routeSlug = Effect.map(HttpRouter.RouteContext, (route) => route.params.slug ?? "");
    const appMcp = Effect.gen(function* () {
      const request = yield* localRequest(config.port, config.browserOrigin);
      const slug = yield* routeSlug;
      if (!Schema.is(AppSlug)(slug))
        return HttpServerResponse.jsonUnsafe(
          { error: "AppNotFound", message: `There is no app named "${slug}".` },
          { status: 404 },
        );
      const challenge = HttpServerResponse.empty({
        status: 401,
        headers: {
          "www-authenticate": `Bearer resource_metadata="${passThroughMetadataUrl(slug)}", scope="mcp offline_access"`,
          "cache-control": "no-store",
        },
      });
      const grant = localBearer(config, request.headers.authorization)
        ? undefined
        : yield* oauth.authenticate(new Headers(request.headers)).pipe(
            Effect.map((access) => access.grant),
            Effect.catchTag("LocalMcpUnauthorized", () => Effect.succeed(null)),
          );
      if (grant === null) return challenge;
      if (grant !== undefined && (grant.target.kind !== "mcp" || grant.target.app !== slug))
        return challenge;
      if (grant !== undefined) {
        const bound = yield* appGrant(grant.id).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.orDie,
        );
        if (bound === undefined || !bound.live || bound.app !== slug) return challenge;
      }
      if (passThrough === undefined) return HttpServerResponse.empty({ status: 404 });
      const web = yield* HttpServerRequest.toWeb(request);
      return HttpServerResponse.fromWeb(
        yield* passThrough({
          owner: localOwner,
          slug,
          request: web,
          caller: localOperator,
          allows: (app) =>
            grant === undefined ? undefined : passThroughNarrowing(grant.policy, app, slug),
          events:
            grant === undefined
              ? undefined
              : eventsHandler(localMcpBackend(sql, executor, grant.id, Effect.succeed(grant))),
        }),
      );
    }).pipe(
      Effect.catchTags({
        AuthForbidden: refusedMcpRequest,
        LocalMcpAuthUnavailable: refusedMcpRequest,
      }),
    );
    const appMcpResource = Effect.map(routeSlug, (slug) =>
      !Schema.is(AppSlug)(slug)
        ? HttpServerResponse.empty({ status: 404 })
        : HttpServerResponse.jsonUnsafe(
            {
              resource: passThroughResource(slug),
              authorization_servers: [`${oauth.origin}/api/auth`],
              scopes_supported: ["mcp", "offline_access"],
              bearer_methods_supported: ["header"],
              resource_name: `Executor Local: ${slug}`,
            },
            { headers: { "cache-control": "no-store" } },
          ),
    );
    return {
      http,
      whoami,
      approvals: host.approvals,
      appMcp: appsHost ? appMcp : undefined,
      appMcpResource: appsHost ? appMcpResource : undefined,
    };
  });
