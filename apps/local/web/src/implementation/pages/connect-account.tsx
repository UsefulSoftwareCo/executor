import { savedCheckText } from "@executor-js/ui/dashboard/account-check-copy";
import type { AccountSubmission } from "@executor-js/ui/contracts/credentials";
import type { DashboardError } from "../../contracts/errors.ts";
import { AsyncResult } from "effect/reactivity";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit, Cause, Option, Redacted, Result } from "effect";
import { useEffect, useState, type ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { LockKeyholeIcon, Tick02Icon } from "@hugeicons/core-free-icons";
import type { AccountConnection } from "@executor-js/sdk";
import type { ConnectionGrant } from "@executor-js/local-server/account-connections";
import { providerDisplayUrl } from "@executor-js/ui/contracts/dashboard";
import {
  connectionDetailsAtom,
  connectionEntryAtom,
  submitConnectionAtom,
  cancelConnectionAtom,
} from "../../contracts/account-connections.ts";
import { appAtom } from "../../contracts/api.ts";
import { Button } from "@executor-js/ui/components/button";
import { useQuery } from "@executor-js/ui/dashboard/context";
import { ConnectionLinkFailure, ProviderIcon } from "../components/common.tsx";
import { AccountForm } from "@executor-js/ui/dashboard/account-form";
import { LinkOAuthFields } from "./oauth-fields.tsx";
import { useSettled, leaveDocument } from "@executor-js/ui/hooks/settle";
import { parseUrl } from "@executor-js/utils/url";

export function ConnectAccountPage() {
  const entry = useAtomValue(connectionEntryAtom);
  const result = useAtomValue(connectionDetailsAtom);
  return (
    <main className="account-connect-page min-h-dvh [padding:28px_20px_48px] flex flex-col items-center gap-8">
      <div className="account-connect-brand flex items-center gap-2.25 text-[18px] font-semibold [&_img]:w-6 [&_img]:h-6">
        <img src="/favicon.png" alt="" />
        executor
      </div>
      <section className="account-connect-card w-full max-w-105 p-[28px] border border-border rounded-[12px] bg-background [&_h1]:text-[22px] [&_h1]:font-semibold [&_h1]:tracking-[-0.03em] [&_h1]:[margin:0_0_8px] [&_.setup-form]:w-full [&_.setup-form]:max-w-none [&_.setup-form]:p-0 [&_.setup-form]:border-0 [&_.setup-form_.form-actions_>_button]:w-full [&_>_button]:w-full max-[480px]:py-[22px] max-[480px]:px-[18px]">
        {!entry ? (
          <>
            <h1 className="text-[22px] font-semibold tracking-[-0.035em] leading-[1.35] [&>span]:text-muted-foreground [&>span]:text-[13px] [&>span]:font-mono [&>span]:font-normal [&>span]:ml-[8px] [&>span]:align-middle">
              Open a new connection link
            </h1>
            <p className="text-[13px] text-muted-foreground">
              Ask your agent for a link to connect this account.
            </p>
          </>
        ) : AsyncResult.isFailure(result) ? (
          <ConnectionLinkFailure cause={result.cause} />
        ) : !AsyncResult.isSuccess(result) || !result.value ? (
          <h1 className="text-[22px] font-semibold tracking-[-0.035em] leading-[1.35] [&>span]:text-muted-foreground [&>span]:text-[13px] [&>span]:font-mono [&>span]:font-normal [&>span]:ml-[8px] [&>span]:align-middle">
            Loading connection…
          </h1>
        ) : (
          <ConnectionForm
            key={entry.connection}
            grant={entry}
            connection={result.value.connection}
            failure={
              result.value.completion && Result.isFailure(result.value.completion) ? (
                <ConnectionLinkFailure
                  cause={Cause.fail(result.value.completion.failure)}
                  layout="compact"
                />
              ) : undefined
            }
          />
        )}
      </section>
    </main>
  );
}

function ConnectionForm({
  grant,
  connection,
  failure,
}: {
  readonly grant: ConnectionGrant;
  readonly connection: AccountConnection;
  readonly failure?: ReactNode;
}) {
  const [state, setState] = useState(connection.state);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Cause.Cause<DashboardError>>();
  const submit = useSettled(useAtomSet(submitConnectionAtom, { mode: "promiseExit" }));
  const cancel = useSettled(useAtomSet(cancelConnectionAtom, { mode: "promiseExit" }));
  const refresh = useAtomRefresh(connectionDetailsAtom);
  if (state.status !== "pending")
    return (
      <div className="account-connect-result py-[24px] px-0 text-center [&_>_svg]:[margin:0_auto_18px] [&_p]:text-[13px] [&_p]:text-muted-foreground">
        {failure && <div className="mb-5 text-left">{failure}</div>}
        {state.status === "completed" && (
          <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} aria-hidden size={28} />
        )}
        <h1 className="text-[22px] font-semibold tracking-[-0.035em] leading-[1.35] [&>span]:text-muted-foreground [&>span]:text-[13px] [&>span]:font-mono [&>span]:font-normal [&>span]:ml-[8px] [&>span]:align-middle">
          {state.status === "completed"
            ? "Account connected"
            : state.status === "cancelled"
              ? "Connection cancelled"
              : "This link has expired"}
        </h1>
        <p>
          {state.status === "completed"
            ? `${state.account.label} · ${connection.provider.definition.name}`
            : state.status === "expired"
              ? "Ask your agent for a new connection link."
              : "No credentials were saved."}
        </p>
        {state.status === "completed" && <p>Connected to {connection.target.name}.</p>}
        {connection.state.status === "completed" && connection.state.check !== undefined && (
          <p role="status" className="text-amber-600 dark:text-amber-400">
            {savedCheckText(connection.state.check)}
          </p>
        )}
        {connection.target.format === "new" && (
          <ReturnToApp
            grant={grant}
            {...(state.status === "completed" ? { connected: connection.target } : {})}
          />
        )}
        <p className="field-hint text-muted-foreground text-[12px] font-normal leading-[1.5] [.mcp-install-content_>_&]:mt-5">
          You can return to your agent.
        </p>
      </div>
    );
  return (
    <>
      <header className="account-connect-heading mb-7 [&_>_.provider-icon]:mb-4.5">
        <ProviderIcon
          name={connection.provider.definition.name}
          url={providerDisplayUrl(connection.provider.definition)}
          large
        />
        <h1 className="text-[22px] font-semibold tracking-[-0.035em] leading-[1.35] [&>span]:text-muted-foreground [&>span]:text-[13px] [&>span]:font-mono [&>span]:font-normal [&>span]:ml-[8px] [&>span]:align-middle">
          Connect {connection.provider.definition.name}
        </h1>
        <p className="text-[13px] text-muted-foreground">For {connection.target.name}</p>
      </header>
      {failure && <div className="-mt-3 mb-4">{failure}</div>}
      <AccountForm
        provider={connection.provider}
        newFormat={connection.target.format === "new"}
        {...(connection.reconnectAccount ? { account: connection.reconnectAccount } : {})}
        Failure={ConnectionLinkFailure}
        submitLabel="Connect account"
        disabled={pending}
        onPendingChange={setPending}
        submit={(input: AccountSubmission) => submit({ ...grant, ...input })}
        onSaved={(account) => {
          setState({ status: "completed", account });
          if (connection.target.format === "new") refresh();
        }}
        oauth={(props) => (
          <LinkOAuthFields
            provider={connection.provider}
            grant={grant}
            onSaved={(account) => {
              setState({ status: "completed", account });
              if (connection.target.format === "new") refresh();
            }}
            {...(connection.reconnectAccount ? { account: connection.reconnectAccount } : {})}
            {...props}
          />
        )}
      />
      {error && <ConnectionLinkFailure cause={error} />}
      <p className="account-connect-privacy flex items-center justify-center gap-1.5 [margin:22px_0_8px] text-[13px] text-muted-foreground">
        <HugeiconsIcon icon={LockKeyholeIcon} strokeWidth={2} aria-hidden size={13} />
        Credentials go directly to Executor.
      </p>
      <Button
        variant="ghost"
        disabled={pending}
        onClick={() => {
          setPending(true);
          void cancel({ payload: grant }).then((exit) => {
            setPending(false);
            if (Exit.isSuccess(exit)) setState(exit.value.state);
            else {
              setError(exit.cause);
              refresh();
            }
          });
        }}
      >
        Cancel
      </Button>
    </>
  );
}

function ReturnToApp({
  grant,
  connected,
}: {
  readonly grant: ConnectionGrant;
  readonly connected?: AccountConnection["target"];
}) {
  const [target, setTarget] = useState<string>();
  const [noReturn, setNoReturn] = useState(false);
  const { connection } = grant;
  const token = Redacted.value(grant.token);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/dashboard/api/apps-host/connections/${encodeURIComponent(connection)}/return`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : undefined))
      .then((body: { readonly url?: string | null } | undefined) => {
        if (body?.url === null) setNoReturn(true);
        const url = typeof body?.url === "string" ? parseUrl(body.url) : null;
        if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) return;
        setTarget(url.href);
        leaveDocument((here) => here.assign(url.href));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [connection, token]);
  if (target !== undefined)
    return (
      <p>
        <a href={target}>Back to the app</a>
      </p>
    );
  return noReturn && connected !== undefined ? <OpenPagelessApp app={connected} /> : null;
}

function OpenPagelessApp({ app }: { readonly app: AccountConnection["target"] }) {
  const detail = useQuery(appAtom(app.app));
  if (Option.isNone(detail.data) || detail.data.value.uiUrl !== null) return null;
  return (
    <p>
      <a
        className="underline underline-offset-4"
        href={`/apps/${encodeURIComponent(app.app)}?view=accounts`}
      >
        {`Open ${app.name} in Executor`}
      </a>
    </p>
  );
}
