import { HostedAppAccounts } from "./app-accounts.ts";
import { HostedResourceAccess } from "./resource-access.ts";
import { HostedOAuthClients } from "./oauth-clients.ts";
import { HostedSchedules } from "./schedules.ts";
import { HostedContext } from "./context.ts";
import { HostedAppAccess, HostedAppManagementApi, HostedFrameworkApi } from "./app-management.ts";
export { HostedAppManagementApi } from "./app-management.ts";
import { CatalogListing, CatalogQuery } from "@executor-js/catalog/contracts";
import { RequestRejection } from "@executor-js/sdk/core";
import { Context, Schema } from "effect";
import { HostedGroups } from "./groups.ts";
import { HostedMcpConnections } from "./mcp-connections.ts";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { BrowserSessionOnly, RequireBrowserSession, Viewer } from "./auth.ts";
import { HostedOrganization, RequireOrganization } from "./organization.ts";
import { HostedApps } from "./apps.ts";
import { HostedAccounts, HostedOAuthCallbacks } from "./accounts.ts";
import { HostedAppData } from "./app-data.ts";
import { HostedWebhookSetup } from "./webhook-setup.ts";
import { HostedWorkflows } from "./workflows.ts";
import { HostedWebhooks } from "./webhooks.ts";
import { HostedTools } from "./tools.ts";
import { HostedSkills } from "./skills.ts";
import { HostedFeedback } from "./feedback.ts";
import { HostedToolCalls } from "./tool-call-log.ts";

export const Health = Schema.Struct({ status: Schema.Literal("ok") });

export interface HostedApiDocument extends Omit<OpenApi.OpenAPISpec, "components"> {
  readonly components: Omit<OpenApi.OpenAPISpec["components"], "securitySchemes"> & {
    readonly securitySchemes: Record<
      string,
      | OpenApi.OpenAPISecurityScheme
      | {
          readonly type: "oauth2";
          readonly description?: string;
          readonly flows: {
            readonly authorizationCode: {
              readonly authorizationUrl: string;
              readonly tokenUrl: string;
              readonly scopes: Record<string, string>;
            };
          };
        }
    >;
  };
}

const organizationDescription =
  "Organization ID or slug. Call context.get (GET /api/context) to read the organization for the current credential.";

export const hostedApiDocument = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
  origin: string,
  cookiePrefix: string,
): HostedApiDocument => {
  const security = new Map<string, Array<OpenApi.OpenAPISecurityRequirement>>();
  HttpApi.reflect(api, {
    onGroup: () => {},
    onEndpoint: ({ endpoint, group, middleware, mergedAnnotations }) => {
      if (Context.get(mergedAnnotations, OpenApi.Exclude))
        throw new Error("Product API endpoints must appear in OpenAPI.");
      if (![...middleware].some((service) => service.key === RequestRejection.key))
        throw new Error(
          `Product API endpoint ${group.identifier}.${endpoint.identifier} must declare request rejections.`,
        );
      const id = Context.getOrElse(endpoint.annotations, OpenApi.Identifier, () =>
        group.topLevel ? endpoint.identifier : `${group.identifier}.${endpoint.identifier}`,
      );
      if (security.has(id)) throw new Error(`Duplicate product API operation: ${id}`);
      security.set(
        id,
        [...middleware].some((service) => service.key === RequireBrowserSession.key) ||
          Context.get(mergedAnnotations, BrowserSessionOnly)
          ? [{ browserSession: [] }]
          : [...middleware].some((service) => service.key === HostedAppAccess.key)
            ? [{ oauth: ["executor"] }, { browserSession: [] }, { mcp: ["mcp"] }]
            : [...middleware].some((service) => service.key === RequireOrganization.key)
              ? [{ oauth: ["executor"] }, { browserSession: [] }]
              : [],
      );
    },
  });
  const document = OpenApi.fromApi(api);
  let count = 0;
  const paths = Object.fromEntries(
    Object.entries(document.paths).map(([path, item]) => [
      path,
      {
        ...item,
        ...Object.fromEntries(
          (["get", "post", "put", "patch", "delete", "head", "options", "trace"] as const).flatMap(
            (method) => {
              const operation = item[method];
              if (operation === undefined) return [];
              const required = security.get(operation.operationId);
              if (required === undefined)
                throw new Error(`Undeclared product API operation: ${operation.operationId}`);
              count++;
              return [
                [
                  method,
                  {
                    ...operation,
                    parameters: operation.parameters.map((parameter) =>
                      parameter.in === "path" && parameter.name === "organization"
                        ? {
                            ...parameter,
                            schema: { ...parameter.schema, description: organizationDescription },
                          }
                        : parameter,
                    ),
                    security: required.length === 0 ? operation.security : required,
                  },
                ],
              ];
            },
          ),
        ),
      },
    ]),
  );
  if (count !== security.size) throw new Error("Product API and OpenAPI operation counts differ.");
  return {
    ...document,
    components: {
      ...document.components,
      securitySchemes: {
        ...document.components.securitySchemes,
        browserSession: {
          type: "apiKey",
          in: "cookie",
          name: `${new URL(origin).protocol === "https:" ? "__Secure-" : ""}${cookiePrefix}.session_token`,
          description:
            "Browser-managed session. Sign in through this deployment; bearer credentials cannot call session-only endpoints.",
        },
        oauth: {
          type: "oauth2",
          flows: {
            authorizationCode: {
              authorizationUrl: "/api/auth/oauth2/authorize",
              tokenUrl: "/api/auth/oauth2/token",
              scopes: { executor: "Use Executor in the selected organization" },
            },
          },
        },
        mcp: {
          type: "oauth2",
          description:
            "The sign-in an MCP client or the executor CLI uses. Approved for all apps, it can create, read, change and deploy the apps its user can manage. Approved for a scoped connection, it can only list that connection's apps.",
          flows: {
            authorizationCode: {
              authorizationUrl: "/api/auth/oauth2/authorize",
              tokenUrl: "/api/auth/oauth2/token",
              scopes: { mcp: "Use the MCP endpoint and manage apps" },
            },
          },
        },
      },
    },
    paths,
  };
};

export const HostedApi = HttpApi.make("executor-hosted")
  .add(
    HostedAppAccounts,
    HostedWebhookSetup,
    HostedWebhooks,
    HostedWorkflows,
    HostedApps,
    HostedSkills,
    HostedSchedules,
    HostedAccounts,
    HostedOAuthCallbacks,
    HostedTools,
    HostedOrganization,
    HostedGroups,
    HostedResourceAccess,
    HostedOAuthClients,
    HostedAppData,
    HostedMcpConnections,
    HostedFeedback,
    HostedToolCalls,
  )
  .add(HostedContext)
  .add(HttpApiGroup.make("health").add(HttpApiEndpoint.get("get", "/health", { success: Health })))
  .add(
    HttpApiGroup.make("viewer")
      .add(HttpApiEndpoint.get("get", "/api/viewer", { success: Viewer }))
      .middleware(RequireBrowserSession),
  )
  .add(
    HttpApiGroup.make("catalog")
      .add(
        HttpApiEndpoint.get("list", "/api/catalog", {
          query: CatalogQuery,
          success: CatalogListing,
        }),
      )
      .middleware(RequireBrowserSession),
  )
  .addHttpApi(HostedAppManagementApi)
  .addHttpApi(HostedFrameworkApi)
  .middleware(RequestRejection);
