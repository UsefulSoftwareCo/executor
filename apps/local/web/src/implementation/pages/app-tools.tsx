import { activeId, isNewFormat } from "@executor-js/sdk";
import type { AppId } from "@executor-js/sdk";
import { AsyncResult } from "effect/reactivity";
import { Failure } from "../components/common.tsx";
import { useHydrated } from "@executor-js/ui/hooks/hydrated";
import { useAtomValue } from "@effect/atom-react";
import {
  AccountNotFound,
  OAuthReconnectRequired,
  ToolCallFailed,
  type App,
} from "@executor-js/sdk";
import type { DashboardAccount } from "@executor-js/local-server/contracts";
import { Cause, Option, Schema } from "effect";
import { ToolBrowser } from "@executor-js/ui/dashboard/tools";
import { runningAs, ToolRunner } from "@executor-js/ui/dashboard/tool-runner";
import type { RequirementAccounts } from "@executor-js/ui/contracts/app-accounts";
import {
  emptyManyRequirements,
  usedOnePasswordNote,
  type FailureProps,
} from "@executor-js/ui/contracts/dashboard";
import { toolRunAdvice } from "@executor-js/ui/contracts/tool-run-failure";
import { HugeiconsIcon } from "@hugeicons/react";
import { Key01Icon } from "@hugeicons/core-free-icons";
import {
  callToolAtom,
  checkingAccounts,
  toolDetailAtom,
  toolsAtom,
  toolCatalogAtom,
  toolRunApprovalAtoms,
} from "../../contracts/api.ts";
import { appToolReadiness, accountSetupFailure } from "../../contracts/dashboard.ts";
import type { DashboardError } from "../../contracts/errors.ts";
import { Button } from "@executor-js/ui/components/button";
import { Link, useNavigate } from "@tanstack/react-router";

interface AppToolsProps {
  readonly app: App;
  readonly requirements: readonly RequirementAccounts<DashboardAccount>[];
  readonly selected: string | undefined;
}

function AccountSetup({
  app,
  disconnected,
}: {
  readonly app: App;
  readonly disconnected: boolean;
}) {
  return (
    <div className="app-account-setup flex items-center gap-3.5 p-[22px] border border-border rounded-[8px] [&_>_svg]:text-muted-foreground [&_>_svg]:shrink-0 [&_>_div]:flex-1 [&_>_div]:min-w-0 [&_h2]:text-[14px] [&_h2]:font-medium [&_p]:text-[13px] [&_p]:text-muted-foreground [&_p]:mt-1 [&_>_[data-slot='button']]:shrink-0 max-[740px]:flex-wrap max-[740px]:p-[18px] max-[740px]:[&_>_div]:basis-[calc(100%_-_32px)] max-[740px]:[&_>_[data-slot='button']]:ml-8">
      <HugeiconsIcon icon={Key01Icon} strokeWidth={2} size={18} aria-hidden />
      <div>
        <h2>{disconnected ? "Account disconnected" : "Connect an account"}</h2>
        <p>
          {disconnected
            ? "Connect an account to use this app again."
            : "Connect an account to load this app’s tools."}
        </p>
      </div>
      <Button asChild>
        <Link to="/apps/$appId" params={{ appId: app.id }} search={{ view: "accounts" }}>
          View accounts
        </Link>
      </Button>
    </div>
  );
}

const activeAccounts = (entry: RequirementAccounts<DashboardAccount>) => {
  if (entry.requirement.cardinality !== "many") return entry;
  const fitting = entry.using.filter((account) => account.provider === entry.requirement.provider);
  return fitting.length === 0 ? entry : { ...entry, using: fitting };
};

export function AppTools(props: AppToolsProps) {
  const requirements = props.requirements.map(activeAccounts);
  const readiness = appToolReadiness(props.app, requirements);
  switch (readiness.state) {
    case "not-deployed":
      return (
        <EmptyStatePanel title="No version yet">Deploy this app to load its tools.</EmptyStatePanel>
      );
    case "missing":
      return <AccountSetup app={props.app} disconnected={false} />;
    case "reconnect":
      return (
        <AccountReconnect app={props.app.id} accounts={readiness.accounts} status="Needs sign-in" />
      );
    case "rejected":
      return (
        <AccountReconnect
          app={props.app.id}
          accounts={readiness.accounts}
          status="Credentials refused"
        />
      );
    case "unavailable":
      return (
        <p role="alert" className="text-sm text-muted-foreground">
          Account status is unavailable. Check Accounts and try again.
        </p>
      );
    case "ready":
      return <LiveAppTools {...props} requirements={requirements} />;
  }
}

function AccountReconnect({
  app,
  accounts,
  status,
}: {
  readonly app: AppId;
  readonly accounts: ReadonlyArray<DashboardAccount>;
  readonly status: string;
}) {
  return (
    <div className="accounts-section">
      {accounts.map((account) => (
        <div
          className="app-account-setup flex items-center gap-3.5 p-[22px] border border-border rounded-[8px] [&_>_svg]:text-muted-foreground [&_>_svg]:shrink-0 [&_>_div]:flex-1 [&_>_div]:min-w-0 [&_h2]:text-[14px] [&_h2]:font-medium [&_p]:text-[13px] [&_p]:text-muted-foreground [&_p]:mt-1 [&_>_[data-slot='button']]:shrink-0 max-[740px]:flex-wrap max-[740px]:p-[18px] max-[740px]:[&_>_div]:basis-[calc(100%_-_32px)] max-[740px]:[&_>_[data-slot='button']]:ml-8"
          key={account.id}
        >
          <HugeiconsIcon icon={Key01Icon} strokeWidth={2} size={18} aria-hidden />
          <div>
            <h2>
              {account.label || account.providerName}{" "}
              <span className="sign-in-status text-sign-in-warning text-[11px] font-medium whitespace-nowrap [.app-account-setup_h2_&]:ml-2">
                {status}
              </span>
            </h2>
            <p>{usedOnePasswordNote(account) ?? "Sign in again to load tools."}</p>
          </div>
          <Button asChild>
            <Link to="/apps/$appId" params={{ appId: app }} search={{ view: "accounts" }}>
              Reconnect
            </Link>
          </Button>
        </div>
      ))}
    </div>
  );
}

function WriteFailure(props: FailureProps<DashboardError>) {
  const error = Cause.findErrorOption(props.cause);
  const recovery =
    Option.isSome(error) && Schema.is(ToolCallFailed)(error.value)
      ? toolRunAdvice(error.value, false)
      : undefined;
  return <Failure {...props} recovery={recovery} />;
}

function LiveAppTools({ app, requirements, selected }: AppToolsProps) {
  const hydrated = useHydrated();
  const checking = useAtomValue(checkingAccounts) || !hydrated;
  const checksAccounts = !isNewFormat(app) && requirements.length > 0;
  const shown = (scope: "user" | "app") =>
    Object.fromEntries(
      requirements
        .filter((entry) => entry.requirement.scope === scope)
        .map(({ slot, using }) => [slot, using.map((account) => account.id)]),
    );
  const navigate = useNavigate();
  const catalog = { app: app.id, version: activeId(app) };
  const atom = toolsAtom(catalog);
  const result = useAtomValue(atom);
  const setup = AsyncResult.isFailure(result) ? accountSetupFailure(result.cause) : Option.none();
  if (Option.isSome(setup))
    return <AccountSetup app={app} disconnected={Schema.is(AccountNotFound)(setup.value)} />;
  const failure = AsyncResult.isFailure(result)
    ? Cause.findErrorOption(result.cause)
    : Option.none();
  const reconnect = Option.isSome(failure)
    ? Option.filter(failure, Schema.is(OAuthReconnectRequired))
    : Option.none();
  if (Option.isSome(reconnect)) {
    const account = requirements
      .flatMap((entry) => entry.linked)
      .find((account) => account.id === reconnect.value.account);
    if (account !== undefined)
      return <AccountReconnect app={app.id} accounts={[account]} status="Needs sign-in" />;
  }
  return (
    <ToolBrowser
      Failure={Failure}
      key={`${app.id}:${activeId(app)}`}
      query={toolCatalogAtom(catalog)}
      detail={(tool) => toolDetailAtom({ ...catalog, tool: tool.name })}
      selected={selected}
      empty={
        emptyManyRequirements(requirements).length > 0 ? (
          <AccountSetup app={app} disconnected={false} />
        ) : undefined
      }
      onSelect={(tool) => {
        void navigate({
          to: "/apps/$appId",
          params: { appId: app.id },
          search: { view: "tools", tool },
        });
      }}
      renderAction={(tool) => (
        <ToolRunner
          key={tool.name}
          accountsRefreshing={checksAccounts && checking}
          tool={tool.name}
          call={callToolAtom({
            app: app.id,
            version: activeId(app) ?? undefined,
            tool: tool.name,
            ...(checksAccounts
              ? { shownAccounts: { app: shown("app"), user: shown("user") } }
              : {}),
            kind: tool.readOnly === true ? "query" : "mutation",
          })}
          approval={(requestId) => toolRunApprovalAtoms({ app: app.id, requestId })}
          detail={toolDetailAtom({ ...catalog, tool: tool.name })}
          Failure={tool.readOnly === true ? Failure : WriteFailure}
          accounts={runningAs(requirements)}
        />
      )}
    />
  );
}

import { EmptyStatePanel } from "@executor-js/ui/dashboard/empty-state";
