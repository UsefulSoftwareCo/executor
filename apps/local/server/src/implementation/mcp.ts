import {
  GrantId,
  GrantForbidden,
  McpWhoami,
  grantAuthorization,
  grantRefusal,
  restrictMcpBackend,
  requestedMcpAddress,
  targetsAccount,
  namedToolMode,
  grantToolMode,
  unrecordedRefusal,
  untargetedLinkRefusal,
  type ApprovalMode,
  type Grant,
  type McpAddress,
  type ToolMode,
} from "@executor-js/mcp-auth";
import { Connection } from "@executor-js/mcp-auth/connections";
import { localBearer, localRequest } from "./auth.ts";
import type { ServerConfig } from "../contracts/config.ts";
import { LocalMcpAuthUnavailable, LocalMcpUnauthorized, type LocalMcpOAuth } from "./mcp-oauth.ts";
import {
  CurrentMcpExecution,
  makeMcp,
  mcpSessionsKept,
  refusedMcpRequest,
  type McpBackend,
  type McpLimits,
  nativePageNotFound,
} from "@executor-js/mcp";
import { recordCallDetails, type ToolCallCaller } from "@executor-js/sdk/tool-call-log";
import type { LocalToolCallLog } from "./tool-call-log.ts";

type NativeAppsOf = NonNullable<McpBackend<Error>["nativeApps"]>;
import { annotateSkillRead, executorIntro } from "@executor-js/app-templates/executor";
import {
  ElicitationFailed,
  eventRelayUrl,
  resolveLinkedAccounts,
  type AppId,
  type ApprovalRequestId,
  type VersionId,
  type Executor,
  type ToolCallResult,
  type ToolInvocationOptions,
  type ToolKind,
  type ToolName,
  type ToolPending,
  type ToolResumeResult,
} from "@executor-js/sdk/core";
import { appVersion, versionRequirementAccounts } from "./app-accounts.ts";
import { localOwner } from "./owners.ts";
import {
  appListOf,
  appsHostBackend,
  appsHostPlane,
  declaredEventTypes,
} from "@executor-js/apps-host";
import { withRequestLookups } from "@executor-js/apps-host/portable";
import { localAppsHostCalls, localOperator } from "./apps-host.ts";
import { SqlClient } from "effect/sql";
import { Clock, Config, Context, Duration, Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";

const LoggedMcpCall = Context.Reference<boolean>("local/LoggedMcpCall", {
  defaultValue: () => false,
});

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
        subject: localOperator.user.id,
      }),
    unsubscribeEvent: ({ key }) => executor.events.unsubscribe({ ...key, principal }),
    eventDefinitions: () =>
      Effect.flatMap(appListOf(executor)({}), (apps) => declaredEventTypes(executor, apps)),
    listSkills: (input, options) => executor.skills.list(input, options),
    bundleSkills: (input, options) => executor.skills.bundle(input, options),
    readSkill: (input) => executor.skills.read(input),
    openSkill: (input, choose) => executor.skills.open(input, choose),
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
  origin?: string,
  log?: LocalToolCallLog,
): McpBackend<Error | G | GrantForbidden> => {
  const restricted = restrictMcpBackend<Error, G>(
    grantedBackend(sql, executor, principal),
    current,
  );
  const accounts = (version: Effect.Success<ReturnType<typeof appVersion>>) =>
    Effect.gen(function* () {
      const authority = grantAuthorization((yield* current).policy);
      const {
        appLinks,
        userLinks: linked,
        permittedUserLinks,
      } = yield* versionRequirementAccounts(
        sql,
        executor,
        version,
        targetsAccount(authority, version.app.id),
      );
      const refusal = untargetedLinkRefusal(authority, version.app.id, linked);
      if (refusal !== undefined) return yield* new GrantForbidden({ refusal });
      return yield* resolveLinkedAccounts({
        app: version.app.id,
        version: version.version,
        appLinks,
        userLinks: permittedUserLinks,
      });
    });
  const resolved = <I extends { readonly app: AppId; readonly version?: VersionId | undefined }>(
    input: I,
    pinned: boolean,
  ) =>
    executor.apps.get({ app: input.app }).pipe(
      Effect.flatMap((app) => appVersion(executor, app, pinned ? input.version : undefined)),
      Effect.flatMap((version) =>
        accounts(version).pipe(
          Effect.tap((accounts) =>
            recordCallDetails({ version: version.version ?? undefined, accounts }),
          ),
        ),
      ),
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
    openSkill: (input, choose) =>
      resolved(input, true).pipe(Effect.flatMap((input) => restricted.openSkill(input, choose))),
    listTools: (input, options) =>
      resolved(input, false).pipe(Effect.flatMap((input) => restricted.listTools(input, options))),
    searchableTools: (input, options) =>
      resolved(input, false).pipe(
        Effect.flatMap((input) => restricted.searchableTools(input, options)),
      ),
    callTool: (input, options) =>
      resolved(input, false).pipe(Effect.flatMap((input) => restricted.callTool(input, options))),
    resolvesCallAccounts: () => Effect.succeed(true),
  };
  const caller = Effect.map(CurrentMcpExecution, (execution): ToolCallCaller => ({
    source: "agent",
    sourceId: principal,
    ...(execution === undefined ? {} : { execution }),
  }));
  const recordCall = <E, R>(
    input: { readonly app: AppId; readonly tool: ToolName; readonly kind?: ToolKind | undefined },
    work: Effect.Effect<ToolCallResult, E, R>,
  ) =>
    Effect.gen(function* () {
      if (log === undefined || (yield* LoggedMcpCall)) return yield* work;
      const logged = yield* log.call(
        yield* caller,
        input,
        work.pipe(Effect.provideService(LoggedMcpCall, true)),
      );
      return yield* logged.exit;
    });
  const recordResume = <E, R>(
    requestId: ApprovalRequestId,
    work: Effect.Effect<ToolResumeResult | typeof ToolPending.Type, E, R>,
  ) =>
    Effect.gen(function* () {
      if (log === undefined || (yield* LoggedMcpCall)) return yield* work;
      const logged = yield* log.resume(
        requestId,
        work.pipe(Effect.provideService(LoggedMcpCall, true)),
      );
      return yield* logged.exit;
    });
  const served =
    appsHostPlane(executor) === undefined
      ? local
      : appsHostBackend(executor, local, {
          ...localAppsHostCalls(current),
          recordCall,
          recordResume,
          ...(origin === undefined
            ? {}
            : { eventRelayUrl: (subscription: string) => eventRelayUrl(origin, subscription) }),
        });
  if (log === undefined) return served;
  return {
    ...served,
    callTool: (input, options) => recordCall(input, served.callTool(input, options)),
    resumeInvocation: (request, response, options) =>
      recordResume(request.requestId, served.resumeInvocation(request, response, options)),
  };
};

export const localMcp = (
  sql: SqlClient.SqlClient,
  executor: Executor,
  limits: McpLimits,
  config: ServerConfig,
  oauth: LocalMcpOAuth,
  appsPlatform: boolean,
  logFor: (grant: string) => Effect.Effect<LocalToolCallLog>,
) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const idleTtlMillis = yield* Config.Number("EXECUTOR_MCP_SESSION_IDLE_TTL_MS").pipe(
      Config.withDefault(Duration.toMillis(Duration.minutes(30))),
    );
    const sessionLastSeen = new Map<string, number>();
    const RequestBackend = Context.Reference<McpBackend<Error>>("local/McpBackend", {
      defaultValue: () => ({
        listSkills: () => Effect.fail(new LocalMcpUnauthorized()),
        bundleSkills: () => Effect.fail(new LocalMcpUnauthorized()),
        readSkill: () => Effect.fail(new LocalMcpUnauthorized()),
        openSkill: () => Effect.fail(new LocalMcpUnauthorized()),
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
    const RequestToolMode = Context.Reference<ToolMode | undefined>("local/McpToolMode", {
      defaultValue: () => undefined,
    });
    const toolMode = Effect.flatMap(RequestToolMode, (mode) =>
      mode === undefined
        ? Effect.die("MCP request has no authenticated tool mode")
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
        openSkill: (input, choose) =>
          Effect.flatMap(RequestBackend, (b) => b.openSkill(input, choose)),
        listApps: (input) => Effect.flatMap(RequestBackend, (b) => b.listApps(input)),
        listAccounts: (input) => Effect.flatMap(RequestBackend, (b) => b.listAccounts(input)),
        listTools: (input, options) =>
          Effect.flatMap(RequestBackend, (b) => b.listTools(input, options)),
        searchableTools: (input, options) =>
          Effect.flatMap(RequestBackend, (b) => b.searchableTools(input, options)),
        searchTools: (input) => Effect.flatMap(RequestBackend, (b) => b.searchTools(input)),
        eventDefinitions: () =>
          Effect.flatMap(RequestBackend, (b) => b.eventDefinitions?.() ?? Effect.succeed([])),
        ...(appsPlatform
          ? {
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
              nativeApps: {
                declared: Effect.flatMap(
                  RequestBackend,
                  (b) => b.nativeApps?.declared ?? Effect.succeed([]),
                ),
                visible: Effect.flatMap(
                  RequestBackend,
                  (b) => b.nativeApps?.visible ?? Effect.succeed(new Set<string>()),
                ),
                readPage: (input: { readonly slug: string; readonly uri: string }) =>
                  Effect.flatMap(
                    RequestBackend,
                    (b) => b.nativeApps?.readPage(input) ?? Effect.succeed(nativePageNotFound),
                  ),
                served: Effect.flatMap(
                  RequestBackend,
                  (b) => b.nativeApps?.served ?? Effect.succeed([]),
                ),
                resources: Effect.flatMap(
                  RequestBackend,
                  (b) => b.nativeApps?.resources ?? Effect.succeed([]),
                ),
                resourceTemplates: Effect.flatMap(
                  RequestBackend,
                  (b) => b.nativeApps?.resourceTemplates ?? Effect.succeed([]),
                ),
                prompts: Effect.flatMap(
                  RequestBackend,
                  (b) => b.nativeApps?.prompts ?? Effect.succeed([]),
                ),
                readResource: (input: Parameters<NativeAppsOf["readResource"]>[0]) =>
                  Effect.flatMap(
                    RequestBackend,
                    (b) => b.nativeApps?.readResource(input) ?? Effect.succeed(undefined),
                  ),
                getPrompt: (input: Parameters<NativeAppsOf["getPrompt"]>[0]) =>
                  Effect.flatMap(
                    RequestBackend,
                    (b) => b.nativeApps?.getPrompt(input) ?? Effect.succeed(undefined),
                  ),
                complete: (input: Parameters<NativeAppsOf["complete"]>[0]) =>
                  Effect.flatMap(
                    RequestBackend,
                    (b) => b.nativeApps?.complete(input) ?? Effect.succeed(undefined),
                  ),
              },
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
      toolMode,
      instructions: executorIntro,
      limits,
      annotateSkillRead,
      maxSessions: mcpSessionsKept,
    });
    const authorized = (
      authorization: string | undefined,
      headers: Headers,
      address: McpAddress,
      named: ToolMode | undefined,
    ) =>
      Effect.gen(function* () {
        if (localBearer(config, authorization)) {
          const refusal = unrecordedRefusal(address);
          if (refusal !== undefined) return yield* new GrantForbidden({ refusal });
          return {
            id: GrantId.make("local-administrator"),
            policy: { kind: "all" as const },
            target: {
              kind: "mcp" as const,
              mode: address.mode,
              ...(named === undefined ? {} : { toolMode: named }),
            },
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
      const url = new URL(request.url, oauth.origin);
      const address = requestedMcpAddress(url);
      if (address === undefined) return oauth.invalidAddress;
      const current = authorized(
        request.headers.authorization,
        new Headers(request.headers),
        address,
        namedToolMode(url),
      );
      const grant = yield* current;
      const sessionId = request.headers["mcp-session-id"];
      if (sessionId !== undefined) {
        const now = clock.currentTimeMillisUnsafe();
        const lastSeen = sessionLastSeen.get(sessionId);
        if (lastSeen !== undefined && now - lastSeen >= idleTtlMillis) {
          sessionLastSeen.delete(sessionId);
          return HttpServerResponse.jsonUnsafe(
            {
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32600,
                message:
                  "Session not found: this Mcp-Session-Id is unknown or has expired, for example after a server restart. Start a new session by sending initialize without an Mcp-Session-Id header",
              },
            },
            { status: 404 },
          );
        }
        sessionLastSeen.set(sessionId, now);
      }
      const backend = localMcpBackend(
        sql,
        executor,
        grant.id,
        Effect.succeed(grant),
        oauth.origin,
        yield* logFor(grant.id),
      );
      return yield* host.http.pipe(
        appsPlatform ? withRequestLookups : (effect) => effect,
        Effect.provideService(RequestBackend, backend),
        Effect.provideService(Caller, grant.id),
        Effect.provideService(Mode, grant.target.kind === "mcp" ? grant.target.mode : undefined),
        Effect.provideService(
          RequestToolMode,
          grant.target.kind === "mcp" ? grantToolMode(grant.target) : undefined,
        ),
      );
    }).pipe(Effect.catchTags(refusals));
    const whoami = Effect.gen(function* () {
      const request = yield* localRequest(config.port, config.browserOrigin);
      const url = new URL(request.url, oauth.origin);
      const address = requestedMcpAddress(url);
      if (address === undefined) return oauth.invalidAddress;
      const grant = yield* authorized(
        request.headers.authorization,
        new Headers(request.headers),
        address,
        namedToolMode(url),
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
          toolMode: grantToolMode(target),
        }),
        { headers: { "cache-control": "no-store" } },
      );
    }).pipe(Effect.catchTags(refusals));
    return {
      http,
      whoami,
      approvals: host.approvals,
    };
  });
