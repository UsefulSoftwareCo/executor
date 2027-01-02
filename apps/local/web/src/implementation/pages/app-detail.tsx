import { activeId, isNewFormat } from "@executor-js/sdk";
import { lazy } from "react";
import { SplitViewBoundary } from "@executor-js/dashboard-start/split-views";
import type { Query } from "@executor-js/ui/contracts/dashboard";
import { useState, type ReactNode } from "react";
import { AppAccounts } from "./app-accounts.tsx";
import {
  AppOverviewEntries,
  AppWorkflowPreview,
} from "@executor-js/ui/dashboard/app-overview-entries";
import { openAccountConnection } from "../account-connections.ts";
import { appBrowserBindings } from "../../contracts/app-browser.ts";
import { scheduleBindings } from "../../contracts/schedules.ts";
import {
  allResults,
  QueryResult,
  QueryView,
  usePreload,
  useQuery,
} from "@executor-js/ui/dashboard/context";
import {
  missingRequirements,
  requirementAccounts,
  type RequirementLink,
} from "@executor-js/ui/contracts/app-accounts";
import { useAtomSet } from "@effect/atom-react";
import type { App, AppId } from "@executor-js/sdk";
import type {
  AppAccountLink,
  DashboardAccount,
  DashboardOverview,
} from "@executor-js/local-server/contracts";
import { Atom, AsyncResult } from "effect/reactivity";
import { Data, Option } from "effect";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowLeft02Icon, ArrowUpRight01Icon } from "@hugeicons/core-free-icons";
import { appAtom, toolsAtom } from "../../contracts/api.ts";
import { appLinksAtom, userLinksAtom } from "../../contracts/app-accounts.ts";
import { renameAppAtom, acknowledgeApp } from "../../contracts/apps.ts";
import { Link, useBlocker, useNavigate } from "@tanstack/react-router";
import { Failure } from "../components/common.tsx";
import { Button } from "@executor-js/ui/components/button";
import type { DashboardError } from "../../contracts/errors.ts";
import { RenameApp } from "@executor-js/ui/dashboard/rename-app";
import { CopyApp } from "@executor-js/ui/dashboard/copy-app";
import { AppSettings } from "@executor-js/ui/dashboard/app-settings";
import { AfterReads } from "@executor-js/ui/dashboard/after-reads";
import { useDeletingApp } from "@executor-js/ui/hooks/deleting-app";
import { AppDeleting } from "@executor-js/ui/dashboard/app-deleting";
import { AppSetupNotice } from "@executor-js/ui/dashboard/app-setup-notice";
import { AppDetailLayout } from "@executor-js/ui/dashboard/app-detail";
import type { RunDetailView } from "@executor-js/ui/dashboard/app-runs";
import { RunsPreviewLoading } from "@executor-js/ui/dashboard/app-browser-loading";
import {
  AppHostAccounts,
  AppHostOverviewAccounts,
} from "@executor-js/ui/dashboard/app-host-accounts";
import { AppHostSettings } from "@executor-js/ui/dashboard/app-host-settings";
import {
  callsAtom,
  cancelRunAtom,
  rerunRunAtom,
  runAtom,
  runControlKeys,
  runsAtom,
  traceAtom,
  appAccountsAtom,
  appPageKeys,
  appSettingsAtom,
  checkAccountAtom,
  retryHookAtom,
  checkSettingAtom,
  connectAccountAtom,
  linkAccountAtom,
  setSettingAtom,
  unlinkAccountAtom,
} from "../../contracts/records.ts";
import { DesktopAppActions, DesktopAppSection } from "@executor-js/ui/dashboard/desktop-app";
import { ToolDraftScope } from "@executor-js/ui/dashboard/tool-runner";
import { AppTools } from "./app-tools.tsx";
import {
  AppOverview,
  AppOverviewAccounts,
  AppOverviewTools,
  AppOverviewSource,
} from "@executor-js/ui/dashboard/app-overview";
import { appManagement } from "../../contracts/app-management.ts";
import { AppDetailLoading, OverviewCardLoading } from "@executor-js/ui/dashboard/app-loading";
import {
  emptyManyRequirements,
  listedApp,
  type AppView,
} from "@executor-js/ui/contracts/dashboard";
import { useSettled, useSettling } from "@executor-js/ui/hooks/settle";

function TabLoading({ children }: { readonly children: ReactNode }) {
  useSettling(true);
  return <>{children}</>;
}

const AppResources = lazy(() =>
  import("./app-resources.tsx").then((module) => ({ default: module.AppResources })),
);
const AppSkills = lazy(() =>
  import("@executor-js/ui/dashboard/app-skills").then((module) => ({
    default: module.AppSkills<DashboardError>,
  })),
);
const AppSchedules = lazy(() =>
  import("@executor-js/ui/dashboard/schedules").then((module) => ({
    default: module.AppSchedules<DashboardError>,
  })),
);
const AppRuns = lazy(() =>
  import("@executor-js/ui/dashboard/app-runs").then((module) => ({
    default: module.AppRuns<DashboardError>,
  })),
);
const AppRunsPreview = lazy(() =>
  import("@executor-js/ui/dashboard/app-runs").then((module) => ({
    default: module.AppRunsPreview<DashboardError>,
  })),
);
const AppCalls = lazy(() =>
  import("@executor-js/ui/dashboard/app-calls").then((module) => ({
    default: module.AppCalls<DashboardError>,
  })),
);
const AppSource = lazy(() =>
  import("./app-source.tsx").then((module) => ({ default: module.AppSource })),
);
const AppVersions = lazy(() =>
  import("./app-source.tsx").then((module) => ({ default: module.AppVersions })),
);

class PreviewKey extends Data.Class<{
  readonly app: AppId;
  readonly version: App["activeVersion"];
}> {}
const overviewToolsAtom = Atom.family((key: PreviewKey) =>
  Atom.map(
    toolsAtom(key),
    AsyncResult.map((data) => ({ items: data.tools })),
  ),
);

const appWideViews: ReadonlySet<AppView> = new Set([
  "settings",
  "versions",
  "source",
  "history",
  "runs",
  "calls",
]);

function RunActions({ app, run }: { readonly app: AppId; readonly run: RunDetailView }) {
  const cancel = useSettled(useAtomSet(cancelRunAtom, { mode: "promise" }));
  const rerun = useSettled(useAtomSet(rerunRunAtom, { mode: "promise" }));
  if (run.actions.length === 0) return null;
  const params = { params: { app, run: run.run }, reactivityKeys: runControlKeys(app) };
  return (
    <div className="flex gap-2">
      {run.actions.includes("cancel") && (
        <Button variant="outline" size="sm" onClick={() => void cancel(params)}>
          Cancel run
        </Button>
      )}
      {run.actions.includes("rerun") && (
        <Button variant="outline" size="sm" onClick={() => void rerun(params)}>
          Run again
        </Button>
      )}
    </div>
  );
}

const withSummaries = (
  links: readonly AppAccountLink[],
  accounts: readonly DashboardAccount[],
): readonly RequirementLink<DashboardAccount>[] =>
  links.flatMap((link) => {
    const summary = accounts.find((item) => item.id === link.account.id);
    return summary === undefined
      ? []
      : [
          {
            requirement: link.requirement,
            account: link.health === undefined ? summary : { ...summary, health: link.health },
          },
        ];
  });

function NewFormatAccounts({ app: opened }: { readonly app: App }) {
  const app = opened.id;
  const connect = useSettled(useAtomSet(connectAccountAtom, { mode: "promise" }));
  const link = useSettled(useAtomSet(linkAccountAtom, { mode: "promise" }));
  const unlink = useSettled(useAtomSet(unlinkAccountAtom, { mode: "promise" }));
  const check = useSettled(useAtomSet(checkAccountAtom, { mode: "promise" }));
  const retryHook = useSettled(useAtomSet(retryHookAtom, { mode: "promise" }));
  const keys = appPageKeys(app);
  return (
    <AppHostAccounts
      app={opened}
      accounts={appAccountsAtom(app)}
      Failure={Failure}
      canManage
      manageReason=""
      actions={{
        connect: (name) =>
          void connect({ params: { app, name }, reactivityKeys: keys }).then((started) =>
            openAccountConnection(started.url),
          ),
        link: (name, account) =>
          link({ params: { app, name }, payload: { account }, reactivityKeys: keys }),
        unlink: (name, userId, account) =>
          unlink({
            params: { app, name },
            query: {
              ...(userId === undefined ? {} : { userId }),
              ...(account === undefined ? {} : { account }),
            },
            reactivityKeys: keys,
          }),
        check: (name, account) =>
          check({ params: { app, name }, payload: { account }, reactivityKeys: keys }),
        retryHook: (event) => retryHook({ params: { app, event }, reactivityKeys: keys }),
      }}
    />
  );
}

function NewFormatSettings({ app }: { readonly app: AppId }) {
  const save = useSettled(useAtomSet(setSettingAtom, { mode: "promise" }));
  const check = useSettled(useAtomSet(checkSettingAtom, { mode: "promise" }));
  const keys = appPageKeys(app);
  return (
    <AppHostSettings
      settings={appSettingsAtom(app)}
      Failure={Failure}
      canManage
      manageReason=""
      actions={{
        save: (name, value) =>
          save({ params: { app, name }, payload: { value }, reactivityKeys: keys }),
        check: (name) =>
          check({ params: { app, name }, reactivityKeys: keys }).then((answer) =>
            answer.ok ? answer.value : { status: "failed", message: "The app could not be asked." },
          ),
      }}
    />
  );
}

const toolLinks = (id: AppId, data: DashboardOverview) => {
  const accounts = new Map(data.accounts.map((account) => [account.id, account]));
  const rows = (links: NonNullable<DashboardOverview["userLinks"]>) =>
    links.flatMap((link) => {
      const account = accounts.get(link.account);
      return link.app === id && account !== undefined
        ? [{ requirement: link.requirement, account }]
        : [];
    });
  return { app: rows(data.appLinks), user: rows(data.userLinks ?? []) };
};

const noLinkRows = Atom.make(AsyncResult.success([]));
const todaysLinks = <A extends ReadonlyArray<unknown>, E>(
  atom: Query<A, E>,
  skip: boolean,
): Query<A, E> => (skip ? (noLinkRows as unknown as Query<A, E>) : atom);

const newFormatViews: ReadonlySet<AppView> = new Set(["runs", "calls"]);

export function AppDetailPage({
  id,
  tab: requested,
  tool,
  overview,
}: {
  readonly id: AppId;
  readonly tab: AppView;
  readonly tool: string | undefined;
  readonly overview: DashboardOverview;
}) {
  const navigate = useNavigate();
  const [skillDirty, setSkillDirty] = useState(false);
  useBlocker({
    shouldBlockFn: () => skillDirty && !window.confirm("Discard your unsaved changes?"),
    enableBeforeUnload: skillDirty,
  });
  const query = useQuery(appAtom(id));
  const app = Option.isSome(query.data) ? query.data.value.app : listedApp(overview, id);
  const newFormat = app !== undefined && isNewFormat(app);
  const tab = newFormat || !newFormatViews.has(requested) ? requested : "overview";
  const needsSetup = Option.isSome(query.data)
    ? query.data.value.needsSetup
    : overview.setup?.find((item) => item.app === id);
  const waitingForSetup = needsSetup !== null && needsSetup !== undefined;
  const skipLists = newFormat || (tab === "tools" && overview.userLinks !== undefined);
  usePreload(appAtom(id), ...(skipLists ? [] : [appLinksAtom(id), userLinksAtom(id)]));
  const appLinks = useQuery(todaysLinks(appLinksAtom(id), skipLists));
  const userLinks = useQuery(todaysLinks(userLinksAtom(id), skipLists));
  const missing = (forEveryone: boolean) => (
    <div className="space-y-3 p-5 text-sm text-muted-foreground">
      <p>
        {forEveryone
          ? "This app needs an account linked for everyone. Link one under App accounts in Accounts."
          : "Connect an account in Accounts to start using this app."}
      </p>
      <Button variant="outline" size="sm" asChild>
        <Link to="/apps/$appId" params={{ appId: id }} search={{ view: "accounts" }}>
          Go to Accounts
        </Link>
      </Button>
    </div>
  );
  const settingsReads = newFormat ? [appSettingsAtom(id)] : [];
  const pending = <AppDetailLoading view={tab} app={app} selectedTool={tool} canEdit />;
  const deleting = useDeletingApp(id, app, query.result);
  const back = (
    <Link to="/apps" aria-label="Back to apps">
      <HugeiconsIcon icon={ArrowLeft02Icon} size={15} aria-hidden />
      Apps
    </Link>
  );
  if (deleting !== undefined)
    return (
      <AppDetailLayout
        key={id}
        app={deleting.app}
        view="overview"
        canInspectSource={false}
        back={back}
      >
        <AppDeleting gone={deleting.gone} />
      </AppDetailLayout>
    );
  return (
    <AppDetailLayout
      key={id}
      app={app}
      view={tab}
      canInspectSource
      back={back}
      actions={
        app !== undefined &&
        (newFormat || Option.isSome(query.data)) && (
          <DesktopAppActions
            app={id}
            handoff={{ name: app.name }}
            ui={
              Option.isNone(query.data)
                ? { status: "checking", likely: newFormat && !waitingForSetup }
                : query.data.value.uiUrl === null
                  ? { status: "unavailable", reason: "This app's active version has no page." }
                  : {
                      status: "ready",
                      browserOpen: (
                        <Button variant="outline" asChild>
                          <a
                            href={query.data.value.uiUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Open app{" "}
                            <HugeiconsIcon
                              icon={ArrowUpRight01Icon}
                              strokeWidth={2}
                              aria-hidden
                              size={14}
                            />
                          </a>
                        </Button>
                      ),
                    }
            }
          />
        )
      }
    >
      {needsSetup && <AppSetupNotice message={needsSetup.message} settings={needsSetup.settings} />}
      <SplitViewBoundary view={tab} fallback={<TabLoading>{pending}</TabLoading>}>
        {appWideViews.has(tab) ? (
          <QueryResult
            result={query.result}
            Failure={Failure}
            retry={query.refresh}
            pending={pending}
          >
            {(current) => {
              if (tab === "settings")
                return (
                  <AppSettings
                    app={current.app}
                    after={settingsReads}
                    copyAction={
                      !newFormat && (
                        <CopyApp
                          key={current.app.id}
                          Failure={Failure}
                          app={current.app}
                          atoms={appManagement}
                          onApp={acknowledgeApp}
                          onCopied={(copy) =>
                            navigate({
                              to: "/apps/$appId",
                              params: { appId: copy.id },
                              search: { view: "source" },
                            })
                          }
                        />
                      )
                    }
                    renameAction={current.canDelete && <AppRename app={current.app} />}
                    deleteAction={
                      current.canDelete && (
                        <Button variant="destructive" size="sm" asChild>
                          <Link to="/apps/$appId/delete" params={{ appId: id }}>
                            Delete app
                          </Link>
                        </Button>
                      )
                    }
                    notice={
                      !current.canDelete
                        ? "This app is managed by Executor and cannot be renamed or deleted."
                        : newFormat &&
                          "Copying an app built with apps 2 or later is not supported yet."
                    }
                  >
                    {newFormat && <NewFormatSettings app={id} />}
                    <AfterReads reads={settingsReads}>
                      <DesktopAppSection app={current.app.id} uiReady={current.uiUrl !== null} />
                    </AfterReads>
                  </AppSettings>
                );
              if (tab === "runs")
                return (
                  <AppRuns
                    runs={runsAtom(id)}
                    detail={(run) => runAtom(id, run)}
                    actions={(run) => <RunActions app={id} run={run} />}
                    Failure={Failure}
                    people={{ nameOf: (user) => (user === "local" ? "You" : undefined) }}
                  />
                );
              if (tab === "calls")
                return (
                  <AppCalls
                    calls={callsAtom(id)}
                    trace={(trace) => traceAtom(id, trace)}
                    Failure={Failure}
                  />
                );
              if (tab === "versions") return <AppVersions data={current} />;
              return <AppSource data={current} view={tab === "history" ? "history" : "source"} />;
            }}
          </QueryResult>
        ) : (
          <QueryResult
            result={allResults({
              current: query.result,
              appRows: appLinks.result,
              userRows: userLinks.result,
            })}
            Failure={Failure}
            retry={() => {
              query.refresh();
              appLinks.refresh();
              userLinks.refresh();
            }}
            pending={pending}
          >
            {({ current, appRows, userRows }) => {
              const linked =
                tab === "tools" && overview.userLinks !== undefined
                  ? toolLinks(id, overview)
                  : {
                      app: withSummaries(appRows, overview.accounts),
                      user: withSummaries(userRows, overview.accounts),
                    };
              const requirements = requirementAccounts(current.app, linked);
              const version = String(activeId(current.app));
              const ready = missingRequirements(requirements).length === 0;
              const gate = (children: ReactNode) =>
                ready
                  ? children
                  : missing(
                      missingRequirements(requirements).some(
                        (entry) => entry.requirement.scope === "app",
                      ),
                    );
              if (tab === "skills")
                return gate(
                  <AppSkills
                    canEdit
                    app={current.app}
                    bindings={appBrowserBindings(current.app)}
                    Failure={Failure}
                    editing={{
                      atoms: appManagement,
                      onApp: acknowledgeApp,
                      onDirty: setSkillDirty,
                    }}
                  />,
                );
              if (tab === "tools")
                return (
                  <ToolDraftScope key={version}>
                    {gate(
                      <AppTools app={current.app} requirements={requirements} selected={tool} />,
                    )}
                  </ToolDraftScope>
                );
              if (tab === "workflows")
                return gate(<AppResources app={current.app} view="workflows" />);
              if (tab === "webhooks") return <AppResources app={current.app} view="webhooks" />;
              if (tab === "schedules") {
                return (
                  <AppSchedules
                    app={current.app}
                    canEdit
                    actor={undefined}
                    bindings={{
                      ...scheduleBindings({ app: current.app.id }),
                      accounts: overview.accounts,
                    }}
                    Failure={Failure}
                  />
                );
              }
              const previewEmpty = (
                <p className="py-5 text-sm text-muted-foreground">
                  Connect an account in Accounts to load this preview.
                </p>
              );
              if (tab === "overview")
                return (
                  <AppOverview
                    app={current.app}
                    entries={
                      <AppOverviewEntries
                        app={current.app}
                        bindings={appBrowserBindings(current.app)}
                        {...(newFormat ? { workflowsView: "runs" as const } : {})}
                        workflows={
                          newFormat ? (
                            <SplitViewBoundary view="runs" fallback={<RunsPreviewLoading />}>
                              <AppRunsPreview runs={runsAtom(id)} Failure={Failure} />
                            </SplitViewBoundary>
                          ) : (
                            <AppWorkflowPreview
                              empty={previewEmpty}
                              Failure={Failure}
                              sources={
                                ready
                                  ? [
                                      {
                                        key: version,
                                        query: appBrowserBindings(current.app).workflows,
                                      },
                                    ]
                                  : []
                              }
                            />
                          )
                        }
                        Failure={Failure}
                      />
                    }
                    accounts={
                      newFormat ? (
                        <AppHostOverviewAccounts
                          app={current.app}
                          accounts={appAccountsAtom(id)}
                          Failure={Failure}
                        />
                      ) : (
                        <AppOverviewAccounts app={current.app} requirements={requirements} />
                      )
                    }
                    tools={
                      <AppOverviewTools
                        app={current.app}
                        Failure={Failure}
                        empty={
                          waitingForSetup ? (
                            <p className="py-5 text-sm text-muted-foreground">
                              Its tools are listed once the settings it waits for are set.
                            </p>
                          ) : (
                            previewEmpty
                          )
                        }
                        accountsNeeded={
                          emptyManyRequirements(requirements).length === requirements.length &&
                          requirements.length > 0
                        }
                        sources={
                          ready && !waitingForSetup
                            ? [
                                {
                                  key: version,
                                  query: overviewToolsAtom(
                                    new PreviewKey({
                                      app: id,
                                      version: activeId(current.app),
                                    }),
                                  ),
                                },
                              ]
                            : []
                        }
                      />
                    }
                    source={
                      <QueryView
                        query={appManagement.authoring(id)}
                        Failure={Failure}
                        pending={<OverviewCardLoading label="Loading source preview" />}
                      >
                        {(source) => <AppOverviewSource source={source} />}
                      </QueryView>
                    }
                  />
                );
              if (newFormat) return <NewFormatAccounts app={current.app} />;
              return (
                <div className="max-w-3xl space-y-4 p-5 max-[740px]:p-4">
                  <AppAccounts
                    app={current.app}
                    appLinks={linked.app}
                    userLinks={linked.user}
                    accounts={overview.accounts}
                  />
                </div>
              );
            }}
          </QueryResult>
        )}
      </SplitViewBoundary>
    </AppDetailLayout>
  );
}

function AppRename({ app }: { readonly app: App }) {
  const rename = useSettled(useAtomSet(renameAppAtom(app.id), { mode: "promiseExit" }));
  return <RenameApp<DashboardError> app={app} Failure={Failure} rename={(name) => rename(name)} />;
}
