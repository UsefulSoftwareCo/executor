import { dashboardFetch } from "@executor-js/ui/contracts/http";
import { leaveDocument } from "@executor-js/ui/hooks/settle";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { actingOrganizationHeader } from "../../contracts/organization-reference.ts";
import { useNavigate } from "@tanstack/react-router";
import {
  providerDisplayName,
  AccountConnectionId,
  type AppId,
  type Provider,
} from "@executor-js/sdk";
import { Option } from "effect";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@executor-js/ui/components/dialog";
import { ProviderIcon } from "@executor-js/ui/dashboard/common";
import { providerDisplayUrl } from "@executor-js/ui/contracts/dashboard";
import { DetailSkeleton } from "@executor-js/ui/dashboard/loading";
import { savedCheckText } from "@executor-js/ui/dashboard/account-check-copy";
import { Button } from "@executor-js/ui/components/button";
import { QueryResult, useQuery } from "@executor-js/ui/dashboard/context";
import { connectionAtom } from "../../contracts/apps.ts";
import type { ClientRecovery } from "../../contracts/navigation.ts";
import { useOrganizationRoute } from "../components/organization.tsx";
import { HostedFailure } from "../components/dashboard-bindings.tsx";
import { ConnectionFields } from "./connect-account.tsx";

export function ConnectionModal({
  open,
  busy,
  onClose,
  children,
}: {
  readonly open: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] gap-5 overflow-x-hidden overflow-y-auto sm:max-w-[560px]">
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function ConnectionDialogHeader({
  provider,
  action,
  notice,
}: {
  readonly provider: Provider;
  readonly action: "Connect" | "Reconnect";
  readonly notice?: string | undefined;
}) {
  return (
    <div className="flex items-center gap-3 pr-7">
      <ProviderIcon
        name={providerDisplayName(provider.definition)}
        url={providerDisplayUrl(provider.definition)}
      />
      <div className="min-w-0">
        <DialogTitle className="text-base wrap-anywhere">
          {action} {providerDisplayName(provider.definition)}
        </DialogTitle>
        <DialogDescription className={notice ? "mt-1 text-xs" : "sr-only"}>
          {notice ?? `${action} an account for ${providerDisplayName(provider.definition)}.`}
        </DialogDescription>
      </div>
    </div>
  );
}

const returnTokenKey = (connection: string) => `executor:connection-return:${connection}`;

const keepReturnToken = (connection: string) => {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  if (token !== null && /^[a-f0-9]{64}$/u.test(token))
    window.sessionStorage.setItem(returnTokenKey(connection), token);
};

export type ConnectionReturnPath = (connection: string) => string;

export const returnToApp = (
  connection: string,
  returnPath: ConnectionReturnPath | undefined,
  organization?: string,
) => {
  const token = window.sessionStorage.getItem(returnTokenKey(connection));
  if (returnPath === undefined || token === null) return Promise.resolve(false);
  return dashboardFetch(returnPath(connection), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(organization === undefined ? {} : { [actingOrganizationHeader]: organization }),
    },
    body: JSON.stringify({ token }),
  })
    .then((response) => (response.ok ? response.json() : { url: null }))
    .then((answer: { readonly url?: string | null }) => {
      window.sessionStorage.removeItem(returnTokenKey(connection));
      if (typeof answer.url !== "string") return false;
      const target = answer.url;
      leaveDocument((here) => here.assign(target));
      return true;
    })
    .catch(() => false);
};

export function AccountConnectionDialog({
  connectionId,
  client,
  onClose,
  returnPath,
}: {
  readonly connectionId?: AccountConnectionId | undefined;
  readonly client?: typeof ClientRecovery.Type | undefined;
  readonly onClose: () => void;
  readonly returnPath?: ConnectionReturnPath | undefined;
}) {
  return connectionId === undefined ? null : (
    <ResumedConnectionDialog
      key={connectionId}
      connectionId={connectionId}
      client={client}
      onClose={onClose}
      returnPath={returnPath}
    />
  );
}

function ResumedConnectionDialog({
  connectionId,
  client,
  onClose,
  returnPath,
}: {
  readonly connectionId: AccountConnectionId;
  readonly client?: typeof ClientRecovery.Type | undefined;
  readonly onClose: () => void;
  readonly returnPath?: ConnectionReturnPath | undefined;
}) {
  const { organization, slug: organizationSlug, id: organizationId } = useOrganizationRoute();
  const navigate = useNavigate();
  const query = useQuery(connectionAtom({ organization, connection: connectionId }));
  const connection = Option.getOrUndefined(query.data);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const proceed = useCallback(
    (target: {
      readonly id: AccountConnectionId;
      readonly app: AppId;
      readonly format?: "new" | undefined;
    }) => {
      void (
        target.format === "new"
          ? returnToApp(target.id, returnPath, organizationId)
          : Promise.resolve(false)
      ).then((returned) =>
        returned
          ? undefined
          : navigate({
              to: "/org/$organizationSlug/apps/$appId",
              params: { organizationSlug, appId: target.app },
              search: { view: "accounts" },
              replace: true,
            }),
      );
    },
    [returnPath, navigate, organizationSlug, organizationId],
  );
  const savedCheck =
    saved && connection?.state.status === "completed" ? connection.state.check : undefined;
  const proceeded = useRef(false);
  useEffect(() => {
    if (proceeded.current || !saved || connection === undefined) return;
    if (connection.state.status !== "completed" || connection.state.check !== undefined) return;
    proceeded.current = true;
    proceed({ id: connection.id, app: connection.target.app, format: connection.target.format });
  }, [saved, connection, proceed]);
  return (
    <ConnectionModal open busy={busy} onClose={onClose}>
      {connection ? (
        <ConnectionDialogHeader
          provider={connection.provider}
          action={connection.reconnectAccount ? "Reconnect" : "Connect"}
        />
      ) : (
        <>
          <DialogTitle className="text-base">Connect account</DialogTitle>
          <DialogDescription className="sr-only">Load this account connection.</DialogDescription>
        </>
      )}
      {savedCheck !== undefined && connection !== undefined ? (
        <div className="space-y-4">
          <p role="status" className="text-sm text-amber-600 dark:text-amber-400">
            {savedCheckText(savedCheck)}
          </p>
          <Button
            onClick={() =>
              proceed({
                id: connection.id,
                app: connection.target.app,
                format: connection.target.format,
              })
            }
          >
            Continue
          </Button>
        </div>
      ) : (
        <QueryResult
          result={query.result}
          retry={query.refresh}
          Failure={HostedFailure}
          pending={<DetailSkeleton label="Loading account setup" />}
        >
          {(connection) => (
            <ConnectionFields
              connection={connection}
              manualClient={client === "change"}
              editClient={client === "change" ? undefined : client}
              onPendingChange={setBusy}
              onSaved={() => {
                if (connection.target.format !== "new") {
                  proceed({ id: connection.id, app: connection.target.app });
                  return;
                }
                setSaved(true);
                query.refresh();
              }}
            />
          )}
        </QueryResult>
      )}
    </ConnectionModal>
  );
}

export function ConnectionEntry({
  connectionId: id,
  client,
}: {
  readonly connectionId: AccountConnectionId;
  readonly client?: typeof ClientRecovery.Type | undefined;
}) {
  const { organization, slug: organizationSlug } = useOrganizationRoute();
  const navigate = useNavigate();
  const query = useQuery(connectionAtom({ organization, connection: id }));
  const connection = Option.getOrUndefined(query.data);
  const newFormat = connection?.target.format === "new";
  useEffect(() => {
    if (newFormat) keepReturnToken(id);
  }, [id, newFormat]);
  useEffect(() => {
    if (connection === undefined) return;
    const search = { connection: connection.id, client };
    void navigate({
      to: "/org/$organizationSlug/apps/$appId",
      params: { organizationSlug, appId: connection.target.app },
      search: { ...search, view: "accounts" },
      replace: true,
    });
  }, [connection, client, navigate, organizationSlug]);
  return (
    <ConnectionModal
      open
      busy={false}
      onClose={() => {
        void navigate({
          to: "/org/$organizationSlug/accounts",
          params: { organizationSlug },
          search: {},
          replace: true,
        });
      }}
    >
      <DialogTitle className="text-base">Connect account</DialogTitle>
      <DialogDescription className="sr-only">
        Open this connection in its app or account.
      </DialogDescription>
      <QueryResult
        result={query.result}
        retry={query.refresh}
        Failure={HostedFailure}
        pending={<DetailSkeleton label="Loading account setup" />}
      >
        {() => <DetailSkeleton label="Opening account setup" />}
      </QueryResult>
    </ConnectionModal>
  );
}
