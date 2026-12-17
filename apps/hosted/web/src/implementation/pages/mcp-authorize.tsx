import { usePageUrl } from "@executor-js/dashboard-start/page";
import { EmptyState } from "@executor-js/ui/dashboard/empty-state";
import { reportBrowserUsage } from "../../contracts/product-analytics.ts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
import { Cause, Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  grantTarget,
  legacyMcpTarget,
  type GrantTarget,
  type LegacyMcpPath,
} from "@executor-js/mcp-auth/grants";
import {
  McpConsentActions,
  McpConsentDestination,
  McpConsentLayout,
  McpConsentLoading,
  McpConsentSummary,
  consentDestination,
  desktopSignInNote,
} from "@executor-js/ui/dashboard/mcp-consent";
import { McpConnectionFailed, mcpClientAtom, mcpConsentAtom } from "../../contracts/mcp.ts";
import {
  organizationArchived,
  organizationsAtom,
  type OrganizationSummary,
} from "../../contracts/organization.ts";
import { useResourceOrigins } from "../resource-origin.ts";
import { useGrantChoices } from "../components/grant-choices.tsx";
import { useSettled, leaveDocument } from "@executor-js/ui/hooks/settle";

export function McpAuthorizePage() {
  const page = usePageUrl();
  const resourceOrigins = useResourceOrigins();
  const query = page.search.slice(1),
    params = new URLSearchParams(query);
  const clientId = params.get("client_id") ?? "";
  const resources = params.getAll("resource");
  const target = grantTarget(resourceOrigins, resources);
  const legacy =
    resources.length === 1 && resources[0] !== undefined
      ? legacyMcpTarget(resourceOrigins, resources[0])?.path
      : undefined;
  const client = useAtomValue(mcpClientAtom(clientId));
  const organizations = useAtomValue(organizationsAtom);
  if (
    clientId === "" ||
    target === undefined ||
    AsyncResult.isFailure(client) ||
    AsyncResult.isFailure(organizations)
  )
    return (
      <McpConsentLayout description="This connection request could not be loaded.">
        <p role="alert">Start again from your MCP client.</p>
      </McpConsentLayout>
    );
  if (!AsyncResult.isSuccess(client) || !AsyncResult.isSuccess(organizations))
    return <McpConsentLoading rows={4} />;
  return (
    <McpConsent
      query={query}
      target={target}
      legacy={legacy}
      client={client.value.client_name ?? "An application"}
      destination={consentDestination(params.get("redirect_uri"))}
      organizations={organizations.value}
    />
  );
}

function McpConsent({
  query,
  target,
  legacy,
  client,
  destination,
  organizations: all,
}: {
  readonly query: string;
  readonly target: GrantTarget;
  readonly legacy: LegacyMcpPath | undefined;
  readonly client: string;
  readonly destination: string | undefined;
  readonly organizations: readonly OrganizationSummary[];
}) {
  const consent = useSettled(useAtomSet(mcpConsentAtom, { mode: "promiseExit" }));
  const state = useAtomValue(mcpConsentAtom);
  const [error, setError] = useState<string | null>(null);
  const organizations = all.filter((organization) => !organizationArchived(organization));
  const choices = useGrantChoices({ target, legacy, organizations, disabled: state.waiting });
  useEffect(() => reportBrowserUsage({ area: "mcp", action: "consent", outcome: "viewed" }), []);
  const decide = async (accept: boolean) => {
    const action = accept ? "approve_connection" : "decline_connection";
    reportBrowserUsage({ area: "mcp", action, outcome: "started" });
    setError(null);
    const result = await consent({ accept, ...choices.decision, query });
    reportBrowserUsage({
      area: "mcp",
      action,
      outcome: Exit.isSuccess(result) ? "success" : "failure",
    });
    if (Exit.isFailure(result)) {
      const failure = Cause.squash(result.cause);
      setError(
        failure instanceof McpConnectionFailed
          ? failure.message
          : "Unable to complete this connection. Try again.",
      );
      return false;
    }
    leaveDocument((here) => here.assign(result.value.url));
    return true;
  };
  return (
    <McpConsentLayout
      description={
        <p>
          <strong>{client}</strong> wants to connect to Executor.
        </p>
      }
    >
      {organizations.length === 0 && !choices.organizationMissing ? (
        <EmptyState
          size="compact"
          title={all.length > 0 ? "No active organizations" : "No organizations"}
        >
          {all.length > 0
            ? "Your organizations are archived. An owner can unarchive one in its settings, then return here to connect."
            : "Ask an organization admin for an invitation, then return here to connect."}
        </EmptyState>
      ) : (
        <McpConsentSummary
          note={
            target.kind === "desktop" ? (
              <>
                {desktopSignInNote}
                {destination !== undefined && (
                  <>
                    {" "}
                    <McpConsentDestination origin={destination} />
                  </>
                )}
              </>
            ) : destination === undefined ? undefined : (
              <McpConsentDestination origin={destination} />
            )
          }
        >
          {choices.rows}
        </McpConsentSummary>
      )}
      {error && (
        <p role="alert" className="auth-error text-destructive text-[13px]">
          {error}
        </p>
      )}
      <McpConsentActions
        onDecline={() => decide(false)}
        onConnect={organizations.length > 0 ? () => decide(true) : undefined}
        connectDisabled={!choices.ready}
        waiting={state.waiting}
      />
    </McpConsentLayout>
  );
}
