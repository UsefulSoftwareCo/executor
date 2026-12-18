import { hostedAppAccountHandlers } from "./app-account-links.ts";
import {
  AppGitOrigins,
  appManagementHandlers,
  frameworkHandlers,
} from "@executor-js/app-management";
import { HostedAppManagementApi, HostedFrameworkApi } from "../contracts/app-management.ts";
import { hostedAppAccess } from "../app-management.ts";
import { hostedResourceAccessHandlers } from "./resource-access.ts";
import { hostedOAuthClientHandlers } from "./oauth-clients.ts";
import { hostedScheduleHandlers } from "./schedules.ts";
import { requestRejections } from "@executor-js/sdk/core";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HttpServerRequest } from "effect/http";
import { HostedApi } from "../contracts/api.ts";
import { filterCatalog } from "@executor-js/catalog/contracts";
import { HostedCatalog } from "../contracts/catalog.ts";
import {
  AuthenticationUnavailable,
  BearerAuthentication,
  CurrentPrincipal,
} from "../contracts/auth.ts";
import { McpOAuthServer } from "../contracts/mcp.ts";
import { OrganizationForbidden } from "../contracts/organization.ts";
import { hostedOrganizationHandlers } from "./organization.ts";
import { hostedAccountHandlers, hostedOAuthCallbackHandlers } from "./accounts.ts";
import { hostedAppDataHandlers } from "./app-data.ts";
import { hostedWebhookSetupHandlers } from "./webhook-setup.ts";
import { hostedWorkflowHandlers } from "./workflows.ts";
import { hostedWebhookHandlers } from "./webhooks.ts";
import { hostedToolHandlers } from "./tools.ts";
import { hostedAppHandlers } from "./apps.ts";
import { hostedSkillHandlers } from "./skills.ts";
import { hostedGroupHandlers } from "./groups.ts";
import { hostedMcpConnectionHandlers } from "./mcp-connections.ts";
import { hostedFeedbackHandlers } from "./feedback.ts";
import { hostedToolCallHandlers } from "./tool-call-log-reads.ts";

const health = HttpApiBuilder.group(HostedApi, "health", (handlers) =>
  handlers.handle("get", () => Effect.succeed({ status: "ok" as const })),
);

const catalog = HttpApiBuilder.group(HostedApi, "catalog", (handlers) =>
  handlers.handle("list", ({ query }) =>
    Effect.flatMap(HostedCatalog, (catalog) => catalog.list).pipe(
      Effect.map((listing) => ({ ...listing, apps: filterCatalog(listing.apps, query) })),
    ),
  ),
);

const apiContext = HttpApiBuilder.group(HostedApi, "context", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* BearerAuthentication;
    const { connections } = yield* McpOAuthServer;
    return handlers
      .handle("get", () =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const grant = yield* auth.authenticate(new Headers(request.headers), undefined, {
            tools: true,
          });
          if (grant.key !== undefined)
            yield* Effect.annotateCurrentSpan({
              "executor.api_key.id": grant.key.id,
              "executor.user.id": grant.userId,
            });
          return {
            organization: grant.access.organization,
            slug: grant.organizationSlug,
            role: grant.access.role,
            gitOrigins: (yield* AppGitOrigins)(request),
          };
        }),
      )
      .handle("identity", () =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const grant = yield* auth.authenticate(new Headers(request.headers));
          if (grant.grant === undefined) return yield* new OrganizationForbidden();
          return {
            userId: grant.userId,
            email: grant.user.email,
            organization: grant.access.organization,
            slug: grant.organizationSlug,
          };
        }),
      )
      .handle("revoke", () =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const caller = yield* auth.authenticate(new Headers(request.headers));
          if (caller.grant === undefined) return yield* new OrganizationForbidden();
          yield* connections
            .revokeAgent(
              { userId: caller.userId, resource: caller.access.organization },
              caller.grant.id,
            )
            .pipe(
              Effect.catchTag("ConnectedAgentNotFound", () => Effect.void),
              Effect.mapError(() => new AuthenticationUnavailable()),
            );
        }),
      );
  }),
);

export const hostedHandlers = Layer.mergeAll(
  appManagementHandlers(HostedAppManagementApi, HostedApi.identifier).pipe(
    Layer.provide(hostedAppAccess),
  ),
  frameworkHandlers(HostedFrameworkApi, HostedApi.identifier).pipe(Layer.provide(hostedAppAccess)),
  hostedAppAccountHandlers,
  hostedScheduleHandlers,
  health,
  catalog,
  apiContext,
  hostedOrganizationHandlers,
  hostedGroupHandlers,
  hostedResourceAccessHandlers,
  hostedOAuthClientHandlers,
  hostedWebhookSetupHandlers,
  hostedWebhookHandlers,
  hostedWorkflowHandlers,
  hostedAppHandlers,
  hostedSkillHandlers,
  hostedAccountHandlers,
  hostedOAuthCallbackHandlers,
  hostedToolHandlers,
  hostedAppDataHandlers,
  hostedMcpConnectionHandlers,
  hostedFeedbackHandlers,
  hostedToolCallHandlers,
  HttpApiBuilder.group(HostedApi, "viewer", (handlers) =>
    handlers.handle("get", () =>
      Effect.gen(function* () {
        const { userId, sessionId, name } = yield* CurrentPrincipal;
        return { userId, sessionId, name };
      }),
    ),
  ),
).pipe(Layer.provide(requestRejections));
