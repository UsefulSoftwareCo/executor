import { PageFrame, PageHeader } from "./page.tsx";
import { Option } from "effect";
import { AppCardsSkeleton } from "./loading.tsx";
import { useAppsView, type AppsView } from "../hooks/apps-view.ts";
import { Card } from "@executor-js/ui/components/card";
import { useMemo, useState, type ReactNode } from "react";
import { QueryResult, useQuery, useDashboard } from "./context.tsx";
import { HugeiconsIcon } from "@hugeicons/react";
import { AlertCircleIcon, ArrowRight02Icon, Key01Icon } from "@hugeicons/core-free-icons";
import { accountNeeds, hasDeclaredAccounts, type AccountId, type AppId } from "@executor-js/sdk";
import type { Inventory, QueryProps } from "../../contracts/dashboard.ts";
import { accountNeedsSignIn } from "../../contracts/dashboard.ts";
import { missingRequirements, requirementAccounts } from "../../contracts/app-accounts.ts";

import { AppIcon, Empty, SearchInput } from "./common.tsx";
import { Button } from "../components/button.tsx";

export function AppsPage<E>({
  action,
  connect,
  filters,
  filtered = false,
  empty,
  pending,
  query,
  Failure,
}: QueryProps<Inventory, E> & {
  readonly action?: ReactNode;
  readonly connect: ReactNode;
  readonly filters?: ReactNode;
  readonly filtered?: boolean;
  readonly empty?: ReactNode;
  readonly pending?: ReactNode;
}) {
  const { result, data, refresh } = useQuery(query);
  const [search, setSearch] = useState("");
  const [view, chooseView] = useAppsView();
  const showControls =
    !Option.isSome(data) || data.value.apps.length > 0 || Boolean(pending) || filtered;
  return (
    <PageFrame>
      <PageHeader
        title="Apps"
        description="Your installed apps and their linked accounts."
        {...(Option.isSome(data) ? { count: data.value.apps.length } : {})}
      >
        {connect}
        {showControls && action}
      </PageHeader>
      <div className="list-toolbar apps-toolbar mb-4 flex flex-wrap items-center gap-4 max-[600px]:mb-3 max-[600px]:gap-2">
        {(showControls || search.length > 0) && (
          <div className="w-[calc((100%_-_2rem)/3)] shrink-0 max-[1100px]:w-[calc((100%_-_1rem)/2)] max-[600px]:w-auto max-[600px]:min-w-0 max-[600px]:flex-1">
            <SearchInput value={search} onChange={setSearch} placeholder="Search apps…" />
          </div>
        )}
        {filters && (
          <div className="w-[calc((100%_-_2rem)/6)] shrink-0 max-[1100px]:w-[calc((100%_-_1rem)/4)] max-[600px]:w-auto">
            {filters}
          </div>
        )}
        {(showControls || search.length > 0) && (
          <div
            role="group"
            aria-label="Apps view"
            className="ml-auto flex justify-end max-[600px]:w-full"
          >
            <div data-apps-choice={view ?? "saved"} className="inline-flex rounded-lg border p-1">
              {(["cards", "list"] as const).map((option) => (
                <Button
                  key={option}
                  size="sm"
                  data-view={option}
                  variant={view === option ? "secondary" : "ghost"}
                  aria-pressed={view === undefined ? undefined : view === option}
                  onClick={() => chooseView(option)}
                >
                  {option === "cards" ? "Cards" : "List"}
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
      <QueryResult
        result={result}
        Failure={Failure}
        retry={refresh}
        pending={<AppCardsSkeleton view={view} />}
      >
        {(data) => (
          <AppsList
            data={data}
            view={view}
            search={search}
            clearSearch={() => setSearch("")}
            pending={search.length === 0 ? pending : undefined}
            empty={
              empty ?? (
                <Empty title="No apps yet" action={action}>
                  Add an app to get started.
                </Empty>
              )
            }
          />
        )}
      </QueryResult>
    </PageFrame>
  );
}
function AppsList({
  data,
  search,
  clearSearch,
  view,
  empty,
  pending,
}: {
  readonly data: Inventory;
  readonly view: AppsView | undefined;
  readonly search: string;
  readonly clearSearch: () => void;
  readonly empty: ReactNode;
  readonly pending?: ReactNode;
}) {
  const { AppLink } = useDashboard();
  const apps = data.apps.filter((app) => app.name.toLowerCase().includes(search.toLowerCase()));
  const accountsById = useMemo(
    () => new Map(data.accounts.map((account) => [account.id, account])),
    [data.accounts],
  );
  const userIds = useMemo(() => {
    const byApp = new Map<AppId, AccountId[]>();
    for (const link of data.links) {
      const ids = byApp.get(link.app);
      if (ids === undefined) byApp.set(link.app, [link.account]);
      else ids.push(link.account);
    }
    return byApp;
  }, [data.links]);
  const sharedLinks = useMemo(() => {
    const byApp = new Map<AppId, Inventory["appLinks"][number][]>();
    for (const link of data.appLinks) {
      const links = byApp.get(link.app);
      if (links === undefined) byApp.set(link.app, [link]);
      else links.push(link);
    }
    return byApp;
  }, [data.appLinks]);
  return (
    <>
      {data.apps.length === 0 && !pending ? (
        empty
      ) : apps.length === 0 && !pending ? (
        <Empty
          title="No matching apps"
          action={
            <Button variant="outline" onClick={clearSearch}>
              Clear search
            </Button>
          }
        >
          Try another name.
        </Empty>
      ) : (
        <div
          data-apps-view={view ?? "saved"}
          className="app-cards grid grid-cols-3 [grid-auto-rows:1fr] gap-4 max-[1100px]:grid-cols-2 max-[600px]:grid-cols-1 max-[600px]:gap-2"
        >
          {pending}
          {apps.map((app) => {
            const own = (id: AccountId) => accountsById.get(id);
            const userLinked = (userIds.get(app.id) ?? []).flatMap((id) => {
              const account = own(id);
              return account === undefined ? [] : [account];
            });
            const shared = sharedLinks.get(app.id) ?? [];
            const user = Object.entries(app.requirements.accounts).flatMap(([slot, requirement]) =>
              requirement.scope === "user"
                ? userLinked
                    .filter((account) => account.provider === requirement.provider)
                    .map((account) => ({ requirement: slot, account }))
                : [],
            );
            const appScope = shared.map((link) => ({
              requirement: link.requirement,
              account: { id: link.account, provider: link.provider },
            }));
            const missing =
              missingRequirements(requirementAccounts(app, { user, app: appScope })).length > 0;
            const linked: { readonly id: AccountId; readonly label: string }[] = [];
            for (const account of [
              ...userLinked,
              ...shared.map((link) => own(link.account) ?? { id: link.account, label: link.label }),
            ])
              if (!linked.some((item) => item.id === account.id)) linked.push(account);
            const owned = linked.flatMap((account) => {
              const found = own(account.id);
              return found === undefined ? [] : [found];
            });
            const needsSignIn = owned.some((account) => accountNeedsSignIn(account));
            const unavailable = owned.some((account) => account.signIn?.state === "unavailable");
            const provider = accountNeeds(app)[0]?.definition;
            const declared = hasDeclaredAccounts(app)
              ? [...new Set(accountNeeds(app).map((need) => need.definition.name))]
              : undefined;
            const needsSetup = data.setup?.some((entry) => entry.app === app.id) === true;
            return (
              <Card asChild key={app.id} className="gap-0 rounded-lg p-4 shadow-none">
                <AppLink
                  className="app-card flex min-h-[137px] flex-col min-w-0 p-[16px] border border-border rounded-[8px] bg-background [transition:border-color_120ms,_background-color_120ms] hover:border-input hover:bg-muted focus-visible:[outline:2px_solid_var(--ring)] focus-visible:outline-offset-[3px] max-[600px]:grid max-[600px]:min-h-0 max-[600px]:grid-cols-[auto_minmax(0,1fr)_auto] max-[600px]:items-center max-[600px]:gap-x-3 max-[600px]:gap-y-0.5 max-[600px]:px-3.5 max-[600px]:py-3"
                  app={app.id}
                  aria-label={`Open ${app.name}${needsSetup ? ", needs setup" : needsSignIn ? ", needs sign-in" : unavailable ? ", account unavailable" : ""}`}
                >
                  <div className="app-card-heading flex items-center justify-between gap-3 max-[600px]:contents">
                    <div className="app-cell [.app-card_&_strong]:text-[14px] [.app-card_&_strong]:overflow-hidden [.app-card_&_strong]:text-ellipsis [.app-card_&_strong]:whitespace-nowrap flex items-center gap-3 min-w-0 [&_>_div]:min-w-0 [&_strong]:text-[13px] [&_strong]:font-medium [&_strong]:block [&_strong]:wrap-anywhere max-[740px]:[&_strong]:text-[14px] max-[600px]:contents max-[600px]:[&_>_.provider-icon]:row-span-2">
                      <AppIcon app={app} />
                      <div className="max-[600px]:col-start-2 max-[600px]:row-start-1 max-[600px]:self-end">
                        <strong title={app.name}>{app.name}</strong>
                      </div>
                    </div>
                    <HugeiconsIcon
                      icon={ArrowRight02Icon}
                      strokeWidth={2}
                      size={15}
                      className="app-card-arrow shrink-0 text-muted-foreground max-[600px]:col-start-3 max-[600px]:row-span-2 max-[600px]:row-start-1"
                      aria-hidden
                    />
                  </div>
                  <div className="app-card-footer flex items-center justify-between gap-3 mt-auto pt-4 text-[11px] text-muted-foreground max-[600px]:col-start-2 max-[600px]:row-start-2 max-[600px]:mt-0 max-[600px]:self-start max-[600px]:pt-0">
                    <div className="account-cell [.app-card_&]:flex-1 [.app-card_&]:[align-content:start] [.app-card_&]:text-foreground max-[600px]:[.app-card_&]:text-muted-foreground [.app-card_&_>_span]:min-w-0 grid gap-1.25 text-[12px] min-w-0 [&_>_span]:flex [&_>_span]:items-center [&_>_span]:gap-1.5 [&_>_span]:wrap-anywhere [&_svg]:text-muted-foreground [&_svg]:shrink-0">
                      {needsSetup ? (
                        <span className="setup-state inline-flex items-center gap-1">
                          <HugeiconsIcon
                            icon={AlertCircleIcon}
                            strokeWidth={2}
                            aria-hidden
                            size={12}
                          />
                          <span className="app-card-account-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                            Needs setup
                          </span>
                        </span>
                      ) : missing ? (
                        <span className="setup-state inline-flex items-center gap-1">
                          <HugeiconsIcon
                            icon={AlertCircleIcon}
                            strokeWidth={2}
                            aria-hidden
                            size={12}
                          />
                          <span className="app-card-account-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                            Needs account
                          </span>
                        </span>
                      ) : linked.length === 0 ? (
                        <span className="muted text-muted-foreground">
                          {declared !== undefined
                            ? declared.length === 0
                              ? "No account required"
                              : `Uses ${declared.join(", ")}`
                            : provider === undefined
                              ? "No account required"
                              : "No accounts linked"}
                        </span>
                      ) : (
                        <span>
                          {needsSignIn || unavailable ? (
                            <HugeiconsIcon
                              icon={AlertCircleIcon}
                              strokeWidth={2}
                              aria-hidden
                              size={12}
                            />
                          ) : (
                            <HugeiconsIcon icon={Key01Icon} strokeWidth={2} aria-hidden size={12} />
                          )}
                          <span className="app-card-account-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                            {linked.map((account) => account.label || "Unnamed account").join(", ")}
                          </span>
                        </span>
                      )}
                    </div>
                    {(needsSignIn || unavailable) && (
                      <span className="sign-in-status text-sign-in-warning text-[11px] font-medium whitespace-nowrap [.app-account-setup_h2_&]:ml-2">
                        {needsSignIn ? "Needs sign-in" : "Account unavailable"}
                      </span>
                    )}
                  </div>
                </AppLink>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
