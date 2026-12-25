import { grantSettingsHeader, type GrantSettings } from "@executor-js/mcp-auth/grants";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/client";
import { dashboardAuthClientOptions } from "@executor-js/ui/contracts/http";
import type { AuthCallOptions } from "./auth.ts";

export const authClient = createAuthClient({
  ...dashboardAuthClientOptions,
  plugins: [organizationClient(), oauthProviderClient()],
});

interface Decision {
  readonly accept: boolean;
  readonly organization: string | undefined;
  readonly settings: GrantSettings | undefined;
}

const decisionOptions = (options: AuthCallOptions, input: Decision) => ({
  ...options,
  // external: WebKit sends Origin: null for same-origin POSTs under no-referrer.
  // Send only the origin, never the authorization query or device code.
  referrerPolicy: "origin" as const,
  headers: {
    ...options.headers,
    ...(!input.accept || input.organization === undefined
      ? {}
      : { "x-executor-organization": input.organization }),
    ...(!input.accept || input.settings === undefined
      ? {}
      : { [grantSettingsHeader]: JSON.stringify(input.settings) }),
  },
});

export const mcpAuthorization = (options: AuthCallOptions) => ({
  client: (clientId: string) =>
    authClient.oauth2.publicClient({ query: { client_id: clientId } }, options),
  consent: (input: Decision & { readonly query: string }) =>
    authClient.oauth2.consent(
      { accept: input.accept, oauth_query: input.query },
      decisionOptions(options, input),
    ),
  deviceRequest: (userCode: string) =>
    authClient.$fetch<unknown>("/device/request", {
      ...options,
      method: "GET",
      query: { user_code: userCode },
    }),
  decideDevice: (input: Decision & { readonly userCode: string }) =>
    authClient.$fetch<unknown>("/device/decide", {
      ...decisionOptions(options, input),
      method: "POST",
      body: { user_code: input.userCode, accept: input.accept },
    }),
});

export const mcpForbiddenMessage = (code: string | undefined) => {
  switch (code) {
    case "MCP_ORGANIZATION_ACCESS_DENIED":
      return "You no longer have access to this organization. Choose another one.";
    case "SESSION_ORGANIZATION_ONLY":
      return "This window is signed in to one organization. Open this page in your browser to approve it for another.";
    case "VIEWER_CHANGED":
      return "The active account changed. Reload this page to continue.";
    case "MCP_BROWSER_REQUEST_REJECTED":
    case "INVALID_ORIGIN":
    case "MISSING_OR_NULL_ORIGIN":
      return "Executor couldn't verify this browser request. Start again in another browser.";
    default:
      return "Access denied. Check your account and start the connection again.";
  }
};
