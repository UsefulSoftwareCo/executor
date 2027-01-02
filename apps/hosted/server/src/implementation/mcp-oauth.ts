import { browserPersonalTokenAccess, apiKeyAccess, requirePinnedOrganization } from "./api-keys.ts";
import {
  ApprovalMode,
  ConnectionId,
  GrantId,
  ToolMode,
  desktopResource,
  mcpOAuthResources,
} from "@executor-js/mcp-auth";

import type { BetterAuthPlugin, GenericEndpointContext } from "@better-auth/core";
import { APIError, createAuthEndpoint, isAPIError } from "better-auth/api";
import { desktopSessions } from "./desktop-sessions.ts";
import { PatGrant, patGrant, patGrantPrefix } from "./pat-grants.ts";
import { Effect, Schema } from "effect";
import {
  grantOAuthPlugins,
  authCall,
  runAuth,
  type GrantAccess,
  type GrantOAuthOptions,
  type RefreshRejection,
  type OAuthResourceSeedContext,
} from "@executor-js/mcp-auth/oauth";
import { AuthenticationUnavailable } from "../contracts/auth.ts";
import { requireSessionOrganization } from "./session-organization.ts";
import {
  McpAccess,
  McpApprovalForbidden,
  McpUnauthorized,
  type McpConnectionStore,
} from "../contracts/mcp.ts";
import {
  Connection,
  ConnectionIdTaken,
  ConnectionNotFound,
  type ConnectionPolicy,
} from "@executor-js/mcp-auth/connections";
import {
  AgentDisplayName,
  ConnectedAgent,
  ConnectedAgentNotFound,
} from "@executor-js/mcp-auth/agents";
import {
  OrganizationId,
  OrganizationMemberId,
  OrganizationRole,
  organizationOwner,
} from "../contracts/organization.ts";
const Member = Schema.Struct({ id: OrganizationMemberId, role: OrganizationRole });
const membership = (
  context: GenericEndpointContext["context"],
  userId: string,
  organization: OrganizationId,
) =>
  authCall(() =>
    context.adapter.findOne({
      model: "member",
      where: [
        { field: "userId", value: userId },
        { field: "organizationId", value: organization },
      ],
    }),
  ).pipe(
    Effect.flatMap((member) =>
      Schema.decodeUnknownEffect(Member)(member).pipe(
        Effect.mapError(
          () =>
            new APIError("FORBIDDEN", {
              code: "MCP_ORGANIZATION_ACCESS_DENIED",
              message: "You no longer have access to this organization.",
            }),
        ),
      ),
    ),
  );

export type HostedOAuthOrigins = Pick<GrantOAuthOptions, "origin" | "resourceOrigins" | "issuer">;

export type { RefreshRejection };

export type GrantObservers = Pick<
  GrantOAuthOptions,
  "onRefreshRejected" | "onGrantCreated" | "resolveResource"
>;

export type HostedOAuthOptions = HostedOAuthOrigins & GrantObservers;

const hostedGrantOAuth = ({
  origin,
  resourceOrigins,
  issuer,
  onRefreshRejected,
  onGrantCreated,
  resolveResource,
}: HostedOAuthOptions) =>
  grantOAuthPlugins({
    origin,
    resourceOrigins,
    issuer,
    onRefreshRejected,
    onGrantCreated,
    resolveResource,
    scopes: ["mcp", "executor", "desktop", "offline_access"],
    deviceAuthorization: true,
    resources: [
      ...mcpOAuthResources(resourceOrigins.mcp),
      ...resourceOrigins.api.flatMap((resourceOrigin) => [
        { identifier: `${resourceOrigin}/api`, allowedScopes: ["executor", "offline_access"] },
        {
          identifier: desktopResource(resourceOrigin),
          allowedScopes: ["desktop", "offline_access"],
        },
      ]),
    ],
    selectResource: (ctx, userId, required) =>
      Effect.gen(function* () {
        const header = ctx.headers?.get("x-executor-organization") ?? undefined;
        const organization = yield* Schema.decodeUnknownEffect(OrganizationId)(
          required ?? header,
        ).pipe(Effect.mapError(() => new APIError("BAD_REQUEST")));
        if (required !== undefined && header !== undefined && header !== required)
          return yield* Effect.fail(
            new APIError("FORBIDDEN", {
              message: "This connection belongs to a different organization.",
            }),
          );
        yield* membership(ctx.context, userId, organization);
        yield* requireSessionOrganization(ctx, organization);
        return organization;
      }),
    checkResource: (ctx, userId, resource) =>
      Schema.decodeUnknownEffect(OrganizationId)(resource).pipe(
        Effect.mapError(() => new APIError("FORBIDDEN")),
        Effect.flatMap((organization) => membership(ctx.context, userId, organization)),
        Effect.asVoid,
      ),
  });

const parsePatGrant = (id: GrantId) =>
  Effect.try({
    try: () => decodeURIComponent(id.slice(patGrantPrefix.length)),
    catch: () => new APIError("UNAUTHORIZED"),
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(PatGrant))),
    Effect.mapError(() => new APIError("UNAUTHORIZED")),
  );
const projectPatAccess = (
  ctx: GenericEndpointContext,
  identity: Effect.Success<ReturnType<typeof apiKeyAccess>>,
  organization: OrganizationId,
  mode: ApprovalMode,
  toolMode: ToolMode | undefined,
) =>
  Effect.gen(function* () {
    yield* requirePinnedOrganization(identity, organization);
    const member = yield* membership(ctx.context, identity.userId, organization);
    return McpAccess.make({
      userId: identity.userId,
      clientId: `pat:${identity.key.id}`,
      grant: patGrant({ token: identity.key.id, organization, mode, toolMode }),
      access: {
        organization,
        owner: organizationOwner(organization),
        role: member.role,
        memberId: member.id,
      },
    });
  });

export const provisionHostedOAuthResources = (
  origins: HostedOAuthOrigins,
  context: OAuthResourceSeedContext,
) => hostedGrantOAuth(origins).provisionResources(context);

export const provisionHostedConnectionResources = (
  origins: HostedOAuthOrigins,
  context: OAuthResourceSeedContext,
  connection: ConnectionId,
) => hostedGrantOAuth(origins).provisionConnectionResources(context, connection);

export const mcpOAuthPlugins = (options: HostedOAuthOptions) => {
  const oauth = hostedGrantOAuth(options);
  const projectAccess = (ctx: GenericEndpointContext, grant: GrantAccess) =>
    Effect.gen(function* () {
      const organization = yield* Schema.decodeUnknownEffect(OrganizationId)(grant.resource).pipe(
        Effect.mapError(() => new APIError("FORBIDDEN")),
      );
      const member = yield* membership(ctx.context, grant.userId, organization);
      return McpAccess.make({
        userId: grant.userId,
        clientId: grant.clientId,
        grant: grant.grant,
        access: {
          organization,
          owner: organizationOwner(organization),
          role: member.role,
          memberId: member.id,
        },
      });
    });
  const hosted = {
    id: "executor-hosted-grants",
    schema: {
      mcpGrant: {
        fields: { displayName: { type: "string", required: false } },
      },
    },
    endpoints: {
      renameMcpAgent: createAuthEndpoint(
        "/mcp/agents/rename",
        {
          method: "POST",
          metadata: { SERVER_ONLY: true },
          body: Schema.toStandardSchemaV1(
            Schema.Struct({
              userId: Schema.NonEmptyString,
              resource: Schema.NonEmptyString,
              id: GrantId,
              displayName: AgentDisplayName,
            }),
          ),
        },
        (ctx) =>
          runAuth(
            Effect.gen(function* () {
              const { userId, resource, id, displayName } = ctx.body;
              const updated = yield* authCall(() =>
                ctx.context.adapter.updateMany({
                  model: "mcpGrant",
                  where: [
                    { field: "id", value: id },
                    { field: "userId", value: userId },
                    { field: "resource", value: resource },
                    { field: "revoked", value: false },
                  ],
                  update: { displayName },
                }),
              );
              if (updated !== 1) return yield* Effect.fail(new APIError("NOT_FOUND"));
              return { id };
            }),
          ),
      ),
      getMcpBrowserAccess: createAuthEndpoint(
        "/mcp/browser-access",
        {
          method: "POST",
          requireHeaders: true,
          body: Schema.toStandardSchemaV1(Schema.Struct({ id: GrantId })),
          metadata: { SERVER_ONLY: true },
        },
        (ctx) =>
          runAuth(
            Effect.gen(function* () {
              if (!ctx.body.id.startsWith(patGrantPrefix))
                return yield* oauth
                  .lookupBrowser(ctx)
                  .pipe(Effect.flatMap((grant) => projectAccess(ctx, grant)));
              const target = yield* parsePatGrant(ctx.body.id);
              const identity = yield* browserPersonalTokenAccess(ctx, options.origin, target.token);
              return yield* projectPatAccess(
                ctx,
                identity,
                target.organization,
                target.mode,
                target.toolMode,
              );
            }),
          ),
      ),
    },
  } satisfies BetterAuthPlugin;
  const desktop = desktopSessions({
    origin: options.origin,
    authenticate: (ctx) => oauth.authenticate(ctx, "desktop"),
    bindSession: oauth.bindSession,
  });
  return [...oauth.plugins, hosted, desktop] as const;
};

export const mcpBrowserGrantError = (cause: unknown) =>
  isAPIError(cause) && cause.statusCode === 403
    ? new McpApprovalForbidden()
    : isAPIError(cause) && (cause.statusCode === 400 || cause.statusCode === 401)
      ? new McpUnauthorized()
      : new AuthenticationUnavailable();

type ConnectionBody = {
  userId: string;
  resource: string;
  id: string;
  name: string;
  policy: typeof ConnectionPolicy.Encoded;
  toolMode?: ToolMode;
};
export interface McpConnectionApi {
  readonly listMcpConnections: (input: {
    body: { userId: string; resource: string };
  }) => Promise<unknown>;
  readonly createMcpConnection: (input: { body: ConnectionBody }) => Promise<unknown>;
  readonly updateMcpConnection: (input: { body: ConnectionBody }) => Promise<unknown>;
  readonly revokeMcpConnection: (input: {
    body: { userId: string; resource: string; id: string };
  }) => Promise<unknown>;
  readonly listMcpAgents: (input: {
    body: { userId: string; resource: string };
  }) => Promise<unknown>;
  readonly renameMcpAgent: (input: {
    body: { userId: string; resource: string; id: string; displayName: string | null };
  }) => Promise<unknown>;
  readonly revokeMcpAgent: (input: {
    body: { userId: string; resource: string; id: string };
  }) => Promise<unknown>;
}
const storeFailure = (cause: unknown) =>
  isAPIError(cause) ? cause.statusCode : ("unavailable" as const);
export const mcpConnectionStore = (
  call: <A>(run: (api: McpConnectionApi) => Promise<A>) => Effect.Effect<A, unknown>,
): McpConnectionStore => {
  const request = <A>(
    run: (api: McpConnectionApi) => Promise<unknown>,
    schema: Schema.Decoder<A>,
  ) =>
    call(run).pipe(
      Effect.mapError(storeFailure),
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(schema)(value).pipe(
          Effect.mapError(() => "unavailable" as const),
        ),
      ),
    );
  const unavailable = () => new AuthenticationUnavailable();
  return {
    list: (owner) =>
      request((api) => api.listMcpConnections({ body: owner }), Schema.Array(Connection)).pipe(
        Effect.mapError(unavailable),
      ),
    create: (owner, input) =>
      request((api) => api.createMcpConnection({ body: { ...owner, ...input } }), Connection).pipe(
        Effect.mapError((status) =>
          status === 409
            ? new ConnectionIdTaken({ connection: input.id })
            : new AuthenticationUnavailable(),
        ),
      ),
    update: (owner, input) =>
      request((api) => api.updateMcpConnection({ body: { ...owner, ...input } }), Connection).pipe(
        Effect.mapError((status) =>
          status === 404
            ? new ConnectionNotFound({ connection: input.id })
            : new AuthenticationUnavailable(),
        ),
      ),
    revoke: (owner, id) =>
      request(
        (api) => api.revokeMcpConnection({ body: { ...owner, id } }),
        Schema.Struct({ revoked: Schema.Literal(true), id: ConnectionId }),
      ).pipe(
        Effect.map((revoked) => revoked.id),
        Effect.uninterruptible,
        Effect.mapError((status) =>
          status === 404
            ? new ConnectionNotFound({ connection: id })
            : new AuthenticationUnavailable(),
        ),
      ),
    agents: (owner) =>
      request((api) => api.listMcpAgents({ body: owner }), Schema.Array(ConnectedAgent)).pipe(
        Effect.mapError(unavailable),
      ),
    renameAgent: (owner, id, displayName) =>
      request(
        (api) => api.renameMcpAgent({ body: { ...owner, id, displayName } }),
        Schema.Struct({ id: GrantId }),
      ).pipe(
        Effect.map((renamed) => renamed.id),
        Effect.mapError((status) =>
          status === 404
            ? new ConnectedAgentNotFound({ agent: id })
            : new AuthenticationUnavailable(),
        ),
      ),
    revokeAgent: (owner, id) =>
      request(
        (api) => api.revokeMcpAgent({ body: { ...owner, id } }),
        Schema.Struct({ revoked: Schema.Literal(true), id: GrantId }),
      ).pipe(
        Effect.map((revoked) => revoked.id),
        Effect.uninterruptible,
        Effect.mapError((status) =>
          status === 404
            ? new ConnectedAgentNotFound({ agent: id })
            : new AuthenticationUnavailable(),
        ),
      ),
  };
};
