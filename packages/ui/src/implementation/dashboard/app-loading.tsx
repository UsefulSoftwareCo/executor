import {
  CallsLoading,
  RunsLoading,
  RunsPreviewLoading,
  SkillBrowserLoading,
  WorkflowBrowserLoading,
} from "./app-browser-loading.tsx";
import type { ReactElement, ReactNode } from "react";
import { AppDetailLayout } from "./app-detail.tsx";
import { AppHostAccountsLoading } from "./app-host-accounts-loading.tsx";
import {
  accountNeeds,
  hasDeclaredAccounts,
  type App,
  isDeployed,
  isNewFormat,
} from "@executor-js/sdk";
import type { AppView } from "../../contracts/dashboard.ts";
import { Skeleton } from "../components/skeleton.tsx";
import { AppSectionHeader, AppSectionTitle } from "./app-section-header.tsx";
import { AppCallsHeading, AppRunsHeading, RunFilterLoading } from "./app-records-heading.tsx";
import { LiveStatusLoading, NotDeployed } from "./deploy-status.tsx";
import { AppSchedulesLoading } from "./schedules.tsx";
import { SourceBrowserLoading } from "./source-browser.tsx";
import { ToolBrowserLoading } from "./tools.tsx";
import { AccountScopeSection, NoScopeAccounts, accountScopes } from "./app-accounts.tsx";
import { cn } from "../lib/utils.ts";

export function OverviewCardLoading({
  label,
  rows = 4,
  description = true,
  descriptionLines = 1,
}: {
  readonly label: string;
  readonly rows?: number;
  readonly description?: boolean;
  readonly descriptionLines?: 1 | 2;
}) {
  return (
    <div role="status" aria-label={label} className={description ? "divide-y" : "space-y-4 py-5"}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden className={description ? "py-3.5" : ""}>
          <Skeleton className="h-5 w-2/3" />
          {description && (
            <Skeleton className={descriptionLines === 2 ? "mt-1 h-10 w-full" : "mt-1 h-5 w-full"} />
          )}
        </div>
      ))}
      <span className="sr-only">{label}…</span>
    </div>
  );
}

const overviewCards = (app: App | undefined) => [
  { card: "accounts", title: "Accounts" },
  { card: "tools", title: "Tools" },
  { card: "skills", title: "Skills" },
  app !== undefined && isNewFormat(app)
    ? { card: "runs", title: "Runs" }
    : { card: "workflows", title: "Workflows" },
  { card: "source", title: "Source" },
];

export function AppOverviewLoading({ app }: { readonly app?: App | undefined }) {
  return (
    <section role="status" aria-label="Loading overview" className="app-overview w-full">
      <div className={cn("grid grid-cols-1 gap-4 p-7 max-[740px]:p-4", "min-[1100px]:grid-cols-3")}>
        {overviewCards(app).map(({ card, title }) => (
          <section
            key={card}
            aria-label={`App ${card} placeholder`}
            className="flex h-60 min-w-0 flex-col overflow-hidden rounded-lg border bg-background p-5 max-[740px]:p-4"
          >
            <div className="mb-1 flex min-h-9 shrink-0 items-center justify-between gap-3 border-b pb-3">
              <h3 className="text-sm font-medium">{title}</h3>
              <Skeleton className="h-3 w-14" />
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              {card === "runs" ? (
                <RunsPreviewLoading />
              ) : card === "accounts" && app && accountNeeds(app).length === 0 ? (
                <p className="py-5 text-sm text-muted-foreground">
                  {!isDeployed(app) && !hasDeclaredAccounts(app)
                    ? "Account requirements appear after deploying."
                    : "No accounts required."}
                </p>
              ) : (
                <OverviewCardLoading
                  label={`Loading ${card} preview`}
                  rows={card === "source" ? 2 : 4}
                  description={card !== "source"}
                  descriptionLines={card === "skills" || card === "workflows" ? 2 : 1}
                />
              )}
            </div>
          </section>
        ))}
      </div>
    </section>
  );
}

export function AppAccountsLoading({
  app,
  canEdit,
  action,
}: {
  readonly app?: App | undefined;
  readonly canEdit?: boolean | undefined;
  readonly action?: ReactNode;
}) {
  return (
    <section role="status" aria-label="Loading accounts" className="w-full">
      <div className="max-w-3xl space-y-3 p-5 max-[740px]:p-4">
        {app === undefined ? (
          <>
            {action && <div className="mb-4 flex max-w-185 justify-end">{action}</div>}
            <div className="overflow-hidden rounded-lg border">
              <RequirementLoading />
            </div>
          </>
        ) : (
          <div className="accounts-section space-y-8">
            {accountScopes.map(({ scope, title, description }) => {
              const names = accountNeeds(app).flatMap((need) =>
                need.scope === scope ? [need.definition.name] : [],
              );
              return (
                <AccountScopeSection key={scope} title={title} description={description}>
                  {names.length === 0 ? (
                    <NoScopeAccounts app={app} scope={scope} canEdit={canEdit} />
                  ) : (
                    <div className="overflow-hidden rounded-lg border">
                      {names.map((name, index) => (
                        <RequirementLoading key={index} name={name} />
                      ))}
                    </div>
                  )}
                </AccountScopeSection>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

function RequirementLoading({ name }: { readonly name?: string }) {
  return (
    <div className="flex items-center gap-3.5 border-b p-4 last:border-b-0">
      <Skeleton className="size-8.5 shrink-0 rounded-md" />
      <div className="flex-1 space-y-2">
        {name ? (
          <h3 className="text-sm font-medium">{name}</h3>
        ) : (
          <Skeleton className="h-3.5 w-28" />
        )}
        <Skeleton className="h-3 w-24" />
      </div>
    </div>
  );
}

export function AppSettingsLoading({ app }: { readonly app?: App | undefined }) {
  return (
    <section role="status" aria-label="Loading settings" className="w-full">
      <div className="max-w-3xl space-y-6 p-7 max-[740px]:p-4">
        <div className="flex items-center justify-between gap-5 rounded-lg border p-5">
          <div className="space-y-2">
            <h3 className="text-sm font-medium">App name</h3>
            {app ? (
              <p className="text-sm text-muted-foreground">{app.name}</p>
            ) : (
              <Skeleton className="h-5 w-36" />
            )}
          </div>
          <Skeleton className="h-8 max-[740px]:h-11 w-20" />
        </div>
        {app?.copiedFrom && (
          <div className="space-y-2 rounded-lg border p-5">
            <h3 className="text-sm font-medium">Copied from</h3>
            <p className="text-sm">{app.copiedFrom.name}</p>
            <Skeleton className="h-4 w-28" />
            <Skeleton className="mt-3 h-4 w-3/4" />
          </div>
        )}
        <div aria-hidden className="flex items-start justify-between gap-5 rounded-lg border p-5">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-4/5" />
          </div>
          <Skeleton className="h-8 max-[740px]:h-11 w-24" />
        </div>
      </div>
    </section>
  );
}

export function SourceHistoryLoading() {
  return (
    <div role="status" aria-label="Loading history">
      <div className="overflow-hidden rounded-lg border">
        <div aria-hidden className="flex items-start gap-3 p-4">
          <Skeleton className="mt-0.5 size-4.5 shrink-0" />
          <div className="min-w-0 flex-1 space-y-1">
            <Skeleton className="h-5 w-3/5" />
            <Skeleton className="h-4 w-2/5" />
          </div>
          <Skeleton className="h-4 w-14 shrink-0" />
        </div>
      </div>
      <span className="sr-only">Loading history…</span>
    </div>
  );
}

export function AppWorkspaceLoading({
  view = "source",
  app,
}: {
  readonly view?: "source" | "history";
  readonly app?: App | undefined;
}) {
  return (
    <section
      role="status"
      aria-label={view === "history" ? "Loading source history" : "Loading source"}
      className="source-section flex min-h-0 flex-1 flex-col [--source-sidebar-width:16rem]"
    >
      <div className="grid min-h-12 shrink-0 grid-cols-[var(--source-sidebar-width)_minmax(0,1fr)] border-b max-md:grid-cols-1">
        <AppSectionHeader className="min-h-0 justify-start gap-2 border-b-0 border-r max-md:border-r-0">
          <Skeleton className="size-3.75 shrink-0" />
          <span className="font-mono">main</span>
          <Skeleton className="h-3 w-[7ch] shrink-0 font-mono" />
          <AppSectionTitle className="truncate">Working source</AppSectionTitle>
        </AppSectionHeader>
        <AppSectionHeader className="min-h-0 flex-wrap border-b-0 text-muted-foreground">
          <span className="flex min-h-8 items-center">
            <Skeleton className="h-3 w-30" />
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {app === undefined || isDeployed(app) ? <LiveStatusLoading /> : <NotDeployed />}
            <Skeleton className="h-8 max-[740px]:h-11 w-20" />
            <Skeleton className="h-8 max-[740px]:h-11 w-28" />
          </div>
        </AppSectionHeader>
      </div>
      {view === "history" ? (
        <div className="min-h-0 flex-1 overflow-auto p-7 max-[740px]:p-4">
          <div className="mb-5 flex items-center justify-between gap-4">
            <h2 className="text-lg font-semibold">History</h2>
            <Skeleton className="h-4 w-24" />
          </div>
          <SourceHistoryLoading />
        </div>
      ) : (
        <SourceBrowserLoading className="h-auto min-h-80 min-w-0 flex-1 rounded-none border-0" />
      )}
    </section>
  );
}

export function VersionSourceLoading() {
  return (
    <div role="status" aria-label="Loading version source" className="flex min-h-0 flex-1 flex-col">
      <div
        aria-hidden
        className="flex shrink-0 flex-wrap gap-x-8 gap-y-3 border-b px-5 py-3 text-xs max-[740px]:px-4"
      >
        <div className="flex items-center gap-2">
          <span>Deployed</span>
          <Skeleton className="h-4 w-28" />
        </div>
        <div className="flex items-center gap-2">
          <span>Source</span>
          <Skeleton className="h-4 w-14" />
        </div>
      </div>
      <SourceBrowserLoading className="h-auto min-h-0 flex-1 rounded-none border-0" />
    </div>
  );
}

export function AppVersionsLoading() {
  return (
    <section role="status" aria-label="Loading versions" className="flex min-h-0 flex-1 flex-col">
      <div className="grid min-h-0 flex-1 grid-cols-[220px_minmax(0,1fr)] max-[900px]:grid-cols-1 max-[900px]:grid-rows-[auto_minmax(0,1fr)]">
        <div
          aria-hidden
          className="min-h-0 overflow-hidden border-r bg-muted/15 p-2 max-[900px]:max-h-48 max-[900px]:border-r-0 max-[900px]:border-b"
        >
          <div className="space-y-1 rounded-md bg-muted px-3 py-3">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-32" />
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col">
          <div className="flex min-h-14 shrink-0 items-center justify-between border-b px-5 py-3 max-[740px]:px-4">
            <Skeleton className="h-5 w-32" />
          </div>
          <VersionSourceLoading />
        </div>
      </div>
    </section>
  );
}

export function AppDetailLoading({
  view,
  app,
  selectedTool,
  canEdit,
  accountAction,
  filterRuns = false,
}: {
  readonly view: AppView;
  readonly filterRuns?: boolean;
  readonly app?: App | undefined;
  readonly selectedTool?: string | undefined;
  readonly canEdit?: boolean | undefined;
  readonly accountAction?: ReactNode;
}): ReactElement {
  if (app !== undefined && !isDeployed(app)) {
    if (view === "tools" || view === "accounts")
      return (
        <p className="p-5 text-sm text-muted-foreground">
          Deploy this app before using its tools or selecting accounts.
        </p>
      );
    if (view === "versions")
      return (
        <p className="p-7 text-sm text-muted-foreground">
          No versions yet. Deploy from Source when you’re ready.
        </p>
      );
  }
  switch (view) {
    case "skills":
      return <SkillBrowserLoading />;
    case "workflows":
      return <WorkflowBrowserLoading />;
    case "overview":
      return <AppOverviewLoading app={app} />;
    case "accounts":
      if (app !== undefined && isNewFormat(app)) return <AppHostAccountsLoading app={app} />;
      return <AppAccountsLoading app={app} canEdit={canEdit} action={accountAction} />;
    case "webhooks":
      return (
        <p className="p-5 text-sm text-muted-foreground" role="status">
          Loading webhooks…
        </p>
      );
    case "schedules":
      return <AppSchedulesLoading />;
    case "tools":
      return <ToolBrowserLoading selected={selectedTool} />;
    case "source":
    case "history":
      return <AppWorkspaceLoading view={view} app={app} />;
    case "versions":
      return <AppVersionsLoading />;
    case "settings":
      return <AppSettingsLoading app={app} />;
    case "runs":
      return (
        <section className="p-5 min-[900px]:p-7">
          <AppRunsHeading>
            {filterRuns && (
              <>
                <RunFilterLoading label="Started by" />
                <RunFilterLoading label="For" />
              </>
            )}
          </AppRunsHeading>
          <RunsLoading />
        </section>
      );
    case "calls":
      return (
        <section className="p-5 min-[900px]:p-7">
          <AppCallsHeading />
          <CallsLoading />
        </section>
      );
  }
}

export function AppDetailPending({
  view,
  back,
  actions,
  selectedTool,
  accountAction,
}: {
  readonly view: AppView;
  readonly back: ReactNode;
  readonly actions?: ReactNode;
  readonly selectedTool?: string | undefined;
  readonly accountAction?: ReactNode;
}) {
  return (
    <AppDetailLayout app={undefined} view={view} canInspectSource back={back} actions={actions}>
      <AppDetailLoading view={view} selectedTool={selectedTool} accountAction={accountAction} />
    </AppDetailLayout>
  );
}
