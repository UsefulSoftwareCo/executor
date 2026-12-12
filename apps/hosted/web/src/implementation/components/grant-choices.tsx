import { useEffect, useState, type ReactNode } from "react";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  defaultToolMode,
  type ApprovalMode,
  type GrantAccessChoice,
  type GrantSettings,
  type RequestedTarget,
  type LegacyMcpPath,
  type ToolMode,
} from "@executor-js/mcp-auth/grants";
import type { ConnectionId } from "@executor-js/mcp-auth/connections";
import type { OrganizationId } from "@executor-js/hosted-server/organization";
import {
  McpConsentAccess,
  McpConsentApprovals,
  McpConsentRow,
  McpConsentRowFailure,
  McpConsentRowPending,
  McpConsentSelect,
  McpConsentTargetRows,
  McpConsentTools,
  preselectedApprovalMode,
  type ConsentConnectionList,
} from "@executor-js/ui/dashboard/mcp-consent";
import {
  ConnectionOwnerRequest,
  connectionOwnerAtom,
  consentConnectionsAtom,
} from "../../contracts/mcp-connections.ts";
import type { OrganizationSummary } from "../../contracts/organization.ts";

interface PendingConnection {
  readonly organization: OrganizationId;
  readonly known: ReadonlySet<string>;
}

export interface GrantDecision {
  readonly organization: string | undefined;
  readonly settings: GrantSettings | undefined;
}

const listFailure = "Could not load.";

export function useGrantChoices({
  target,
  legacy,
  organizations,
  disabled,
}: {
  readonly target: RequestedTarget;
  readonly legacy?: LegacyMcpPath | undefined;
  readonly organizations: readonly OrganizationSummary[];
  readonly disabled: boolean;
}): {
  readonly rows: ReactNode;
  readonly decision: GrantDecision;
  readonly ready: boolean;
  readonly organizationMissing: boolean;
} {
  const namedConnection = target.kind === "mcp" ? target.connection : undefined;
  const namedOrganization = target.kind === "mcp" ? target.organization : undefined;
  const pinnedOrganization =
    namedOrganization === undefined
      ? undefined
      : organizations.find(
          (item) => String(item.id) === namedOrganization || item.slug === namedOrganization,
        );
  const organizationMissing = namedOrganization !== undefined && pinnedOrganization === undefined;
  const [chosen, setChosen] = useState<OrganizationId>();
  const [access, setAccess] = useState<GrantAccessChoice>(
    namedConnection === undefined ? { kind: "all" } : { kind: "connection", id: namedConnection },
  );
  const [mode, setMode] = useState<ApprovalMode | undefined>(
    target.kind === "mcp" ? preselectedApprovalMode(target.mode) : undefined,
  );
  const [toolMode, setToolMode] = useState<ToolMode>();
  const [pending, setPending] = useState<PendingConnection>();

  const lookup =
    namedOrganization === undefined &&
    namedConnection !== undefined &&
    organizations.length > 1 &&
    chosen === undefined;
  const organization =
    namedOrganization !== undefined
      ? pinnedOrganization?.id
      : lookup
        ? undefined
        : (chosen ?? organizations[0]?.id);
  const chooseOrganization = (next: OrganizationId) => {
    setChosen(next);
    setPending(undefined);
    if (next !== organization) {
      setAccess({ kind: "all" });
      setToolMode(undefined);
    }
  };
  const choose = (next: GrantAccessChoice) => {
    setPending(undefined);
    setAccess(next);
    setToolMode(undefined);
  };
  const openEditor = (known: ReadonlySet<string>) => {
    const slug = organizations.find((item) => item.id === organization)?.slug;
    if (organization === undefined || slug === undefined) return;
    window.open(`/org/${encodeURIComponent(slug)}/connect/new`, "_blank", "noreferrer");
    setPending({ organization, known });
  };
  const fixedOrganization = legacy?.selector !== undefined;
  const chosenConnection =
    legacy?.toolkit === undefined && !fixedOrganization && access.kind === "connection"
      ? access.id
      : undefined;
  const organizationRow =
    namedOrganization !== undefined ? (
      <McpConsentRow label="Organization">
        {pinnedOrganization?.name ?? (
          <span role="alert" className="text-destructive">
            You are not a member of the organization this URL names.
          </span>
        )}
      </McpConsentRow>
    ) : fixedOrganization ? (
      <McpConsentRow label="Organization">The one this Executor v1 URL names</McpConsentRow>
    ) : lookup ? (
      <ConnectionOwner
        request={
          new ConnectionOwnerRequest({
            organizations: organizations.map((item) => item.id),
            connection: namedConnection,
          })
        }
        onFound={(found) => setChosen(found ?? organizations[0]?.id)}
      />
    ) : organizations.length === 1 ? (
      <McpConsentRow label="Organization">{organizations[0]?.name}</McpConsentRow>
    ) : (
      <McpConsentRow label="Organization" htmlFor="mcp-organization">
        <McpConsentSelect
          id="mcp-organization"
          value={organization ?? ""}
          options={organizations.map((item) => ({ value: item.id, label: item.name }))}
          onChange={(value) => {
            const next = organizations.find((item) => item.id === value);
            if (next !== undefined) chooseOrganization(next.id);
          }}
          disabled={disabled}
        />
      </McpConsentRow>
    );
  const rows = organizationMissing ? (
    organizationRow
  ) : target.kind !== "mcp" ? (
    <>
      {organizationRow}
      <McpConsentTargetRows target={target} />
    </>
  ) : (
    <>
      {organizationRow}
      {legacy?.toolkit !== undefined ? (
        <McpConsentRow
          label="Access"
          description="Limited to the apps in your copy of this toolkit."
        >
          Your copy of the toolkit {legacy.toolkit}
        </McpConsentRow>
      ) : fixedOrganization ? (
        <McpConsentRow
          label="Access"
          description="Every app you can use, including later ones, and deploying apps."
        >
          All apps
        </McpConsentRow>
      ) : organization === undefined ? (
        <McpConsentRow label="Access" description="Limited to the apps allowed by this connection.">
          One of your connections
        </McpConsentRow>
      ) : (
        <ConnectionChoice
          organization={organization}
          value={access}
          onChange={choose}
          pending={pending?.organization === organization ? pending : undefined}
          onNewConnection={openEditor}
          disabled={disabled}
        />
      )}
      {mode !== undefined && (
        <McpConsentApprovals mode={mode} onMode={setMode} disabled={disabled} />
      )}
      {toolMode !== undefined ? (
        <McpConsentTools mode={toolMode} onMode={setToolMode} disabled={disabled} />
      ) : legacy?.toolkit !== undefined ? (
        <McpConsentTools mode={undefined} onMode={setToolMode} disabled={disabled} />
      ) : chosenConnection === undefined ? (
        <McpConsentTools mode={defaultToolMode} onMode={setToolMode} disabled={disabled} />
      ) : organization === undefined ? (
        <McpConsentTools mode={undefined} onMode={setToolMode} disabled={disabled} busy />
      ) : (
        <ConnectionTools
          organization={organization}
          connection={chosenConnection}
          onMode={setToolMode}
          disabled={disabled}
        />
      )}
    </>
  );
  const tools = toolMode === undefined ? {} : { toolMode };
  return {
    rows,
    decision: {
      organization: fixedOrganization || namedOrganization !== undefined ? undefined : organization,
      settings:
        target.kind !== "mcp" || mode === undefined
          ? undefined
          : legacy?.toolkit !== undefined
            ? { mode, ...tools }
            : fixedOrganization
              ? { access: { kind: "all" }, mode, ...tools }
              : { access, mode, ...tools },
    },

    organizationMissing,
    ready:
      !organizationMissing &&
      (fixedOrganization ||
        namedOrganization !== undefined ||
        organization !== undefined ||
        namedConnection !== undefined),
  };
}

function ConnectionTools({
  organization,
  connection,
  onMode,
  disabled,
}: {
  readonly organization: OrganizationId;
  readonly connection: ConnectionId;
  readonly onMode: (mode: ToolMode) => void;
  readonly disabled: boolean;
}) {
  const atom = consentConnectionsAtom(organization);
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  const connections = Option.getOrUndefined(AsyncResult.value(result));
  if (connections === undefined)
    return AsyncResult.isFailure(result) && !result.waiting ? (
      <McpConsentRowFailure
        label="Tools"
        message={listFailure}
        retry={retry}
        retrying={result.waiting}
      />
    ) : (
      <McpConsentTools mode={undefined} onMode={onMode} disabled={disabled} busy />
    );
  const saved = connections.find((item) => item.id === connection)?.toolMode;
  return <McpConsentTools mode={saved ?? defaultToolMode} onMode={onMode} disabled={disabled} />;
}

function ConnectionOwner({
  request,
  onFound,
}: {
  readonly request: ConnectionOwnerRequest;
  readonly onFound: (organization: OrganizationId | undefined) => void;
}) {
  const atom = connectionOwnerAtom(request);
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  const found = AsyncResult.isSuccess(result) ? result.value : undefined;
  useEffect(() => {
    if (found !== undefined) onFound(Option.getOrUndefined(found));
  }, [found, onFound]);
  return AsyncResult.isFailure(result) ? (
    <McpConsentRowFailure
      label="Organization"
      message={listFailure}
      retry={retry}
      retrying={result.waiting}
    />
  ) : (
    <McpConsentRowPending label="Organization" />
  );
}

function ConnectionChoice({
  organization,
  value,
  onChange,
  pending,
  onNewConnection,
  disabled,
}: {
  readonly organization: OrganizationId;
  readonly value: GrantAccessChoice;
  readonly onChange: (value: GrantAccessChoice) => void;
  readonly pending: PendingConnection | undefined;
  readonly onNewConnection: (known: ReadonlySet<string>) => void;
  readonly disabled: boolean;
}) {
  const atom = consentConnectionsAtom(organization);
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  const connections = Option.getOrUndefined(AsyncResult.value(result));
  const created =
    pending === undefined
      ? undefined
      : connections?.findLast((connection) => !pending.known.has(connection.id));
  useEffect(() => {
    if (created !== undefined) onChange({ kind: "connection", id: created.id });
  }, [created, onChange]);

  const list: ConsentConnectionList =
    connections !== undefined
      ? { kind: "loaded", connections }
      : AsyncResult.isFailure(result) && !result.waiting
        ? { kind: "failed", retry }
        : { kind: "loading" };
  return (
    <McpConsentAccess
      list={list}
      value={value}
      onChange={onChange}
      onNewConnection={(known) => onNewConnection(new Set(known.map((item) => item.id)))}
      disabled={disabled}
    />
  );
}
