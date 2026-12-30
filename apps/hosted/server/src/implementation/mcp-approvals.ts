import { viewerChangedHeader, viewerHeader } from "@executor-js/dashboard-start/document-api";
import { CurrentPolicy } from "../contracts/authorization.ts";
import { grantAuthorization } from "@executor-js/mcp-auth";
import { checkInvocationAccounts } from "./access.ts";
import { invocationAccounts } from "@executor-js/sdk/core";
import { CurrentUserId, CurrentUserProfile } from "../contracts/auth.ts";
import {
  BrowserApprovalAddress,
  BrowserApprovalAnswer,
  type BrowserApprovals,
} from "@executor-js/mcp/browser";
import { AskedAccounts } from "@executor-js/mcp";
import { Effect, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { CurrentMcpGrant, McpAuthentication } from "../contracts/mcp.ts";
import { restrictMcpBackend, permitsBrowserApproval } from "@executor-js/mcp-auth";
import { CurrentOrganization } from "../contracts/organization.ts";
import type { McpAccess } from "../contracts/mcp.ts";
import { mcpSessionKey } from "./mcp-http.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { hostedMcpBackend } from "./mcp.ts";

import { HostedApprovalQuery } from "../contracts/mcp-browser.ts";
const browserAccess = Effect.gen(function* () {
  const auth = yield* McpAuthentication;
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "POST")
    return HttpServerResponse.empty({ status: 405 });
  if (
    request.headers.authorization !== undefined ||
    request.headers["sec-fetch-site"] === "cross-site" ||
    (request.headers.origin !== undefined && request.headers.origin !== auth.origin) ||
    (request.method === "POST" && request.headers.origin !== auth.origin)
  )
    return HttpServerResponse.empty({ status: 403 });
  const headers = new Headers(request.headers);
  const url = new URL(request.url, auth.origin);
  const query = yield* Schema.decodeUnknownEffect(HostedApprovalQuery)(
    HttpServerRequest.searchParamsFromURL(url),
  );
  headers.set("origin", auth.origin);
  const access = yield* auth.browserGrant(headers, query.grantId);
  const viewer = headers.get(viewerHeader);
  if (viewer !== null && viewer !== access.userId)
    return HttpServerResponse.empty({ status: 403, headers: { [viewerChangedHeader]: "1" } });
  const address = yield* Schema.decodeUnknownEffect(BrowserApprovalAddress)({
    sessionId: query.sessionId,
    requestId: url.pathname.split("/").at(-1),
  });
  return { access, address };
}).pipe(
  Effect.catchTags({
    AuthenticationUnavailable: () => Effect.succeed(HttpServerResponse.empty({ status: 503 })),
    McpUnauthorized: () => Effect.succeed(HttpServerResponse.empty({ status: 401 })),
    McpApprovalForbidden: () => Effect.succeed(HttpServerResponse.empty({ status: 403 })),
    SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
  }),
);

export const browserMcpRequest = <E, R>(
  handle: (
    access: McpAccess,
    address: BrowserApprovalAddress,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  browserAccess.pipe(
    Effect.flatMap((scope) =>
      HttpServerResponse.isHttpServerResponse(scope)
        ? Effect.succeed(scope)
        : handle(scope.access, scope.address),
    ),
    Effect.map((response) =>
      response.pipe(
        HttpServerResponse.setHeader("cache-control", "no-store"),
        HttpServerResponse.setHeader("referrer-policy", "no-referrer"),
      ),
    ),
  );

export const hostedMcpApproval = (
  approvals: BrowserApprovals,
  access: McpAccess,
  address: BrowserApprovalAddress,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!permitsBrowserApproval(access.grant)) return HttpServerResponse.empty({ status: 403 });
    const caller = mcpSessionKey(access);
    const view = yield* approvals.get(caller, address);
    if (view.status === "pending") {
      const backend = yield* hostedMcpBackend.pipe(
        Effect.provideService(CurrentOrganization, access.access),
        Effect.provideService(CurrentPolicy, grantAuthorization(access.grant.policy)),
        Effect.provideService(CurrentUserId, access.userId),
        Effect.provideService(CurrentUserProfile, access.user),
        Effect.provideService(CurrentMcpGrant, access.grant.id),
      );
      const asked =
        request.method === "POST" ? undefined : yield* approvals.askedAccounts(caller, address);
      const restricted = restrictMcpBackend<Error, never>(backend, Effect.succeed(access.grant));
      yield* restricted
        .authorizeElicitation(
          view.request.status === "approval-required"
            ? {
                app: view.request.invocation.app,
                tool: view.request.invocation.tool,
                accounts: invocationAccounts(view.request.invocation),
              }
            : view.request.tool,
        )
        .pipe(Effect.provideService(AskedAccounts, asked));
      if (view.request.status === "approval-required")
        yield* checkInvocationAccounts(
          yield* Effect.flatten(HostedExecutor),
          access.access.owner,
          view.request.invocation,
        ).pipe(
          Effect.provideService(CurrentOrganization, access.access),
          Effect.provideService(CurrentUserId, access.userId),
        );
    }
    if (request.method !== "POST") {
      if (view.status !== "pending") return HttpServerResponse.jsonUnsafe(view);
      const executor = yield* Effect.flatten(HostedExecutor);
      const app = yield* executor.apps.get({
        app:
          view.request.status === "approval-required"
            ? view.request.invocation.app
            : view.request.tool.app,
        owner: access.access.owner,
      });
      return HttpServerResponse.jsonUnsafe({ ...view, appName: app.name });
    }
    const answer = yield* HttpServerRequest.schemaBodyJson(BrowserApprovalAnswer);
    return HttpServerResponse.jsonUnsafe(yield* approvals.answer(caller, address, answer.response));
  }).pipe(
    Effect.catchTags({
      SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
      HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
      AppNotFound: () => Effect.succeed(HttpServerResponse.jsonUnsafe({ status: "unavailable" })),
      StorageError: () => Effect.succeed(HttpServerResponse.empty({ status: 503 })),
      OrganizationForbidden: () => Effect.succeed(HttpServerResponse.empty({ status: 403 })),
      AccountNotFound: () => Effect.succeed(HttpServerResponse.empty({ status: 403 })),
      ElicitationFailed: (error) =>
        Effect.succeed(
          error.reason === "unavailable"
            ? HttpServerResponse.jsonUnsafe({ status: "unavailable" })
            : HttpServerResponse.empty({ status: error.reason === "forbidden" ? 403 : 503 }),
        ),
      ElicitationResponseInvalid: () =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: "The answer does not match this form." },
            { status: 400 },
          ),
        ),
    }),
  );
