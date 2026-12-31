import { usePageUrl } from "@executor-js/dashboard-start/page";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  defaultToolMode,
  grantTarget,
  singleResourceOrigin,
  type ApprovalMode,
  type ToolMode,
} from "@executor-js/mcp-auth/grants";
import type { ConnectionId } from "@executor-js/mcp-auth/connections";
import {
  McpConsentActions,
  McpConsentBrowserApprovals,
  McpConsentDestination,
  McpConsentLayout,
  McpConsentLoading,
  McpConsentRowFailure,
  McpConsentRowPending,
  McpConsentSummary,
  McpConsentTargetRows,
  McpConsentTools,
  consentDestination,
  preselectedApprovalMode,
} from "@executor-js/ui/dashboard/mcp-consent";
import { localMcpClientAtom, localMcpConsentAtom } from "../../contracts/mcp.ts";
import { mcpConnectionsAtom, requiredApprovalAtom } from "../../contracts/mcp-connections.ts";
import { useSettled, leaveDocument } from "@executor-js/ui/hooks/settle";

export function LocalMcpAuthorizePage() {
  const page = usePageUrl();
  const query = page.search.slice(1),
    params = new URLSearchParams(query);
  const id = params.get("client_id") ?? "";
  const target = grantTarget(singleResourceOrigin(page.origin), params.getAll("resource"));
  const destination = consentDestination(params.get("redirect_uri"));
  const client = useAtomValue(localMcpClientAtom(id));
  const submit = useSettled(useAtomSet(localMcpConsentAtom, { mode: "promiseExit" }));
  const pending = useAtomValue(localMcpConsentAtom);
  const [error, setError] = useState<string | null>(null);
  const requiredAtom = requiredApprovalAtom(target?.kind === "mcp" ? target.connection : undefined);
  const required = useAtomValue(requiredAtom);
  const retryRequired = useAtomRefresh(requiredAtom);
  const requiredApproval = AsyncResult.isSuccess(required) ? required.value : undefined;
  const [chosenMode, setMode] = useState<ApprovalMode | undefined>(
    target?.kind === "mcp" ? preselectedApprovalMode(target.mode) : undefined,
  );
  const mode = requiredApproval ?? chosenMode;
  const [toolMode, setToolMode] = useState<ToolMode>();
  const [connectionToolsReady, setConnectionToolsReady] = useState(
    !(target?.kind === "mcp" && target.connection !== undefined),
  );
  const decide = async (accept: boolean) => {
    setError(null);
    const result = await submit({
      accept,
      query,
      settings:
        mode === undefined ? undefined : toolMode === undefined ? { mode } : { mode, toolMode },
    });
    if (Exit.isFailure(result)) {
      setError("This connection could not be completed. Start again from your MCP client.");
      return false;
    }
    leaveDocument((here) => here.assign(result.value.url));
    return true;
  };
  if (id === "" || target?.kind !== "mcp" || AsyncResult.isFailure(client))
    return (
      <McpConsentLayout description="This connection request could not be loaded.">
        <p role="alert">Start again from your MCP client.</p>
      </McpConsentLayout>
    );
  if (!AsyncResult.isSuccess(client)) return <McpConsentLoading rows={3} />;
  return (
    <McpConsentLayout
      description={
        <p>
          <strong>{client.value.client_name ?? "An application"}</strong> wants to connect to
          Executor Local.
        </p>
      }
    >
      <McpConsentSummary
        note={
          destination === undefined ? undefined : <McpConsentDestination origin={destination} />
        }
      >
        <McpConsentTargetRows
          target={target}
          mode={mode}
          approvals={
            AsyncResult.isFailure(required) ? (
              <McpConsentRowFailure
                label="Approvals"
                message="Could not load."
                retry={retryRequired}
                retrying={required.waiting}
              />
            ) : !AsyncResult.isSuccess(required) ? (
              <McpConsentRowPending label="Approvals" />
            ) : requiredApproval !== undefined ? (
              <McpConsentBrowserApprovals />
            ) : undefined
          }
          onMode={setMode}
          disabled={pending.waiting}
        />
        {toolMode !== undefined || target.connection === undefined ? (
          <McpConsentTools
            mode={toolMode ?? defaultToolMode}
            onMode={setToolMode}
            disabled={pending.waiting}
          />
        ) : (
          <ConnectionTools
            connection={target.connection}
            onMode={setToolMode}
            onReady={setConnectionToolsReady}
            disabled={pending.waiting}
          />
        )}
      </McpConsentSummary>
      {error && (
        <p role="alert" className="auth-error text-destructive text-[13px]">
          {error}
        </p>
      )}
      <McpConsentActions
        onDecline={() => decide(false)}
        onConnect={() => decide(true)}
        connectDisabled={
          !AsyncResult.isSuccess(required) ||
          (target.connection !== undefined && toolMode === undefined && !connectionToolsReady)
        }
        waiting={pending.waiting}
      />
    </McpConsentLayout>
  );
}

function ConnectionTools({
  connection,
  onMode,
  onReady,
  disabled,
}: {
  readonly connection: ConnectionId;
  readonly onMode: (mode: ToolMode) => void;
  readonly onReady: (ready: boolean) => void;
  readonly disabled: boolean;
}) {
  const connections = useAtomValue(mcpConnectionsAtom);
  const retry = useAtomRefresh(mcpConnectionsAtom);
  const ready = AsyncResult.isSuccess(connections);
  useEffect(() => {
    onReady(ready);
  }, [onReady, ready]);
  if (AsyncResult.isFailure(connections))
    return (
      <McpConsentRowFailure
        label="Tools"
        message="Could not load."
        retry={retry}
        retrying={connections.waiting}
      />
    );
  if (!ready) return <McpConsentRowPending label="Tools" />;
  const saved = connections.value.find((item) => item.id === connection)?.toolMode;
  return <McpConsentTools mode={saved ?? defaultToolMode} onMode={onMode} disabled={disabled} />;
}
