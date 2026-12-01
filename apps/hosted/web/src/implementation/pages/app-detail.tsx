import { usePreload } from "@executor-js/ui/dashboard/context";
import { AppResources } from "./app-resources.tsx";
import { AppAccounts } from "./app-accounts.tsx";
import { AppSkills } from "@executor-js/ui/dashboard/app-skills";
import {
  AppOverviewEntries,
  AppWorkflowPreview,
} from "@executor-js/ui/dashboard/app-overview-entries";
import { appBrowserBindings } from "../../contracts/app-browser.ts";
import { appLinksAtom, userLinksAtom, type AppAccountLink } from "../../contracts/app-accounts.ts";
import {
  missingRequirements,
  requirementAccounts,
  type RequirementLink,
} from "@executor-js/ui/contracts/app-accounts";
import { AppAccessSettings } from "./resource-settings.tsx";
import { appAccessAtom, listedAppAtom } from "../../contracts/resource-access.ts";
import {
  emptyManyRequirements,
  type AccountSummary,
  type AppView,
} from "@executor-js/ui/contracts/dashboard";
import { AppSchedules, AppSchedulesLoading } from "@executor-js/ui/dashboard/schedules";
import { scheduleBindings } from "../../contracts/schedules.ts";
import { sessionAtom } from "../../contracts/auth.ts";
import { membersAtom } from "../../contracts/organization.ts";
import { AppDetailLoading, OverviewCardLoading } from "@executor-js/ui/dashboard/app-loading";
import { Exit, Option, Schema } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { HostedFailure, useDashboardAtoms } from "../components/dashboard-bindings.tsx";
import { dashboardAtoms } from "../../contracts/dashboard-bindings.ts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  AccountConnectionId,
  AppId,
  hasDeclaredAccounts,
  type App,
  activeId,
  isNewFormat,
} from "@executor-js/sdk";
import { Link, useBlocker, useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowLeft02Icon } from "@hugeicons/core-free-icons";
import { Button } from "@executor-js/ui/components/button";
import { Skeleton } from "@executor-js/ui/components/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@executor-js/ui/components/dialog";
import type { HostedError } from "../../contracts/errors.ts";
import { RenameApp } from "@executor-js/ui/dashboard/rename-app";
import { CopyApp } from "@executor-js/ui/dashboard/copy-app";
import { PublishApp } from "@executor-js/ui/dashboard/publish-app";
import { AppSettings } from "@executor-js/ui/dashboard/app-settings";
import { AppScreen, NoAppScreen } from "./app-screen.tsx";
import {
  AppDetailLayout,
  appScreenTab,
  newFormatSections,
} from "@executor-js/ui/dashboard/app-detail";
import { AppRuns, AppRunsPreview, type RunDetailView } from "@executor-js/ui/dashboard/app-runs";
import { AppCalls } from "@executor-js/ui/dashboard/app-calls";
import { AppSetupNotice } from "@executor-js/ui/dashboard/app-setup-notice";
import type { ComponentType } from "react";
import type { FailureProps } from "@executor-js/ui/contracts/dashboard";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import {
  appHostFactsAtom,
  hostedCallsAtom,
  hostedCancelRunAtom,
  hostedRerunRunAtom,
  hostedRunAtom,
  hostedRunsAtom,
  hostedTraceAtom,
  runControlKeys,
  appPageKeys,
  hostedAppAccountsAtom,
  hostedAppSettingsAtom,
  hostedCheckAccountAtom,
  hostedRetryHookAtom,
  hostedCheckSettingAtom,
  hostedConnectAccountAtom,
  hostedLinkAccountAtom,
  hostedSetSettingAtom,
  hostedUnlinkAccountAtom,
} from "../../contracts/apps-host.ts";
import {
  AppHostAccounts,
  AppHostOverviewAccounts,
} from "@executor-js/ui/dashboard/app-host-accounts";
import { AppHostSettings } from "@executor-js/ui/dashboard/app-host-settings";
import {
  AppOverview,
  AppOverviewAccounts,
  AppOverviewTools,
  AppOverviewSource,
} from "@executor-js/ui/dashboard/app-overview";
import { appManagement } from "../../contracts/app-management.ts";
import { allResults, QueryView, QueryResult, useQuery } from "@executor-js/ui/dashboard/context";
import {
  toolsAtom,
  liveAppAtom,
  acknowledgeApp,
  appError,
  removeAppAtom,
  renameAppAtom,
} from "../../contracts/apps.ts";
import {
  type OrganizationPageReads,
  useOrganization,
  useOrganizationRoute,
} from "../components/organization.tsx";
import { AppTools } from "./app-tools.tsx";
import { AppSource, AppVersions } from "./app-source.tsx";
import { AppDesktopSettings } from "./app-sign-in.tsx";

export const appDetailPageReads: OrganizationPageReads = (organization, params) =>
  Option.match(Schema.decodeUnknownOption(AppId)(params.appId), {
    onNone: () => [],
    onSome: (app) => [
      dashboardAtoms(organization).inventory,
      liveAppAtom({ organization, app }),
      appLinksAtom({ organization, app }),
      userLinksAtom({ organization, app }),
      appAccessAtom({ organization, app }),
      listedAppReads(organization)(app),
    ],
  });

const listedAppReads = Atom.family((organization: OrganizationReference) =>
  Atom.family((app: AppId) =>
    Atom.readable((get) => {
      const listed = get(listedAppAtom(organization)(app));
      if (listed === undefined) return;
      const { entry, accounts } = listed;
      const user = Object.entries(entry.app.requirements.accounts).flatMap(([slot, requirement]) =>
        requirement.scope === "user"
          ? accounts.flatMap(({ account }) =>
              entry.linkedAccounts.includes(account.id) && account.provider === requirement.provider
                ? [{ requirement: slot, account }]
                : [],
            )
          : [],
      );
      const requirements = requirementAccounts(entry.app, { user });
      if (entry.access.canUse) {
        const bindings = appBrowserBindings(organization, entry.app);
        get(bindings.skills);
        if (missingRequirements(requirements).length === 0) {
          get(toolsAtom({ organization, app, version: entry.app.activeVersion ?? undefined }));
          get(bindings.workflows);
        }
      }
      if (entry.access.canManage) get(appManagement(organization).authoring(app));
    }),
  ),
);
const appWideViews: ReadonlySet<AppView> = new Set(["settings", "versions", "source", "history"]);

const noLinks = Atom.make(AsyncResult.success<ReadonlyArray<AppAccountLink>>([]));

const todaysFormat = Atom.make(
  AsyncResult.success({
    format: "today" as const,
    deployedAt: null,
    needsSetup: null,
    databaseFull: null,
  }),
);

const RecordsFailure = HostedFailure as unknown as ComponentType<FailureProps<unknown>>;

const runControlRefused =
  "Only the app creator and organization admins can cancel a run or run it again.";

function HostedRunActions({
  organization,
  app,
  run,
  canManage,
}: {
  readonly organization: OrganizationReference;
  readonly app: AppId;
  readonly run: RunDetailView;
  readonly canManage: boolean;
}) {
  const cancel = useAtomSet(hostedCancelRunAtom, { mode: "promise" });
  const rerun = useAtomSet(hostedRerunRunAtom, { mode: "promise" });
  if (run.actions.length === 0) return null;
  const params = {
    params: { organization, app, run: run.run },
    reactivityKeys: runControlKeys(app),
  };
  return (
    <div className="flex gap-2">
      {run.actions.includes("cancel") && (
        <Button
          variant="outline"
          size="sm"
          disabledReason={canManage ? undefined : runControlRefused}
          onClick={() => void cancel(params)}
        >
          Cancel run
        </Button>
      )}
      {run.actions.includes("rerun") && (
        <Button
          variant="outline"
          size="sm"
          disabledReason={canManage ? undefined : runControlRefused}
          onClick={() => void rerun(params)}
        >
          Run again
        </Button>
      )}
    </div>
  );
}

const withSummaries = (
  links: readonly AppAccountLink[],
  summaries: readonly AccountSummary[],
): readonly RequirementLink<AccountSummary>[] =>
  links.map((link) => ({
    requirement: link.requirement,
    account: {
      ...link.account,
      ...summaries.find((summary) => summary.id === link.account.id),
      signIn: link.signIn,
      ...(link.health === undefined ? {} : { health: link.health }),
    },
  }));

function HostedNewFormatAccounts({
  app,
  canManage,
  manageReason,
}: {
  readonly app: AppId;
  readonly canManage: boolean;
  readonly manageReason: string;
}) {
  const { slug: organizationSlug } = useOrganizationRoute();
  const navigate = useNavigate();
  const connect = useAtomSet(hostedConnectAccountAtom, { mode: "promise" });
  const link = useAtomSet(hostedLinkAccountAtom, { mode: "promise" });
  const unlink = useAtomSet(hostedUnlinkAccountAtom, { mode: "promise" });
  const check = useAtomSet(hostedCheckAccountAtom, { mode: "promise" });
  const retryHook = useAtomSet(hostedRetryHookAtom, { mode: "promise" });
  const keys = appPageKeys(app);
  return (
    <AppHostAccounts
      accounts={hostedAppAccountsAtom(app)}
      Failure={RecordsFailure}
      canManage={canManage}
      manageReason={manageReason}
      actions={{
        connect: (name) =>
          void connect({ params: { app, name }, reactivityKeys: keys }).then((started) =>
            navigate({
              to: "/org/$organizationSlug/connections/$connectionId",
              params: {
                organizationSlug,
                connectionId: AccountConnectionId.make(started.connection),
              },
            }),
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

function HostedNewFormatSettings({
  app,
  canManage,
  manageReason,
}: {
  readonly app: AppId;
  readonly canManage: boolean;
  readonly manageReason: string;
}) {
  const save = useAtomSet(hostedSetSettingAtom, { mode: "promise" });
  const check = useAtomSet(hostedCheckSettingAtom, { mode: "promise" });
  const keys = appPageKeys(app);
  return (
    <AppHostSettings
      settings={hostedAppSettingsAtom(app)}
      Failure={RecordsFailure}
      canManage={canManage}
      manageReason={manageReason}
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

function HostedAppRuns({
  organization,
  app,
  canManage,
}: {
  readonly organization: OrganizationReference;
  readonly app: AppId;
  readonly canManage: boolean;
}) {
  const { organization: organizationId } = useOrganization();
  const members = useAtomValue(membersAtom(organizationId));
  const [caller, setCaller] = useState<string>();
  const [forUser, setForUser] = useState<string>();
  const known = AsyncResult.isSuccess(members) ? members.value.members : [];
  const names = new Map(
    known.map((member) => [member.userId, member.user.name || member.user.email]),
  );
  return (
    <AppRuns
      runs={hostedRunsAtom({ organization, app, caller, forUser })}
      detail={(run) => hostedRunAtom({ organization, app, run })}
      actions={(run) => (
        <HostedRunActions organization={organization} app={app} run={run} canManage={canManage} />
      )}
      Failure={RecordsFailure}
      people={{
        nameOf: (user) => names.get(user),
        ...(canManage
          ? {
              choices: known.map((member) => ({
                id: member.userId,
                name: member.user.name || member.user.email,
              })),
              selected: caller,
              choose: setCaller,
              selectedFor: forUser,
              chooseFor: setForUser,
            }
          : {}),
      }}
    />
  );
}

export function AppDetailPage({
  appId,
  view,
  tool,
  openApp,
  appsHost = false,
}: {
  readonly appsHost?: boolean;
  readonly appId: AppId;
  readonly view?: AppView | undefined;
  readonly tool?: string | undefined;
  readonly openApp?: (app: App) => ReactNode;
}) {
  const { organization, role, slug: organizationSlug } = useOrganizationRoute();
  const navigate = useNavigate();
  const [skillDirty, setSkillDirty] = useState(false);
  useBlocker({
    shouldBlockFn: () => skillDirty && !window.confirm("Discard your unsaved changes?"),
    enableBeforeUnload: skillDirty,
  });
  const atoms = useDashboardAtoms();
  usePreload(...appDetailPageReads(organization, { appId }));
  const inventory = useQuery(atoms.inventory);
  const query = useQuery(liveAppAtom({ organization, app: appId }));
  const app = Option.isSome(query.data)
    ? query.data.value
    : Option.isSome(inventory.data)
      ? inventory.data.value.apps.find((item) => item.id === appId)
      : undefined;
  const requestedView = view ?? (tool === undefined ? "overview" : "tools");
  const linksHere = !(Option.isSome(query.data) && isNewFormat(query.data.value));
  const appLinks = useQuery(linksHere ? appLinksAtom({ organization, app: appId }) : noLinks);
  const userLinks = useQuery(linksHere ? userLinksAtom({ organization, app: appId }) : noLinks);
  const session = useAtomValue(sessionAtom);
  const userId = AsyncResult.isSuccess(session) ? session.value?.user.id : undefined;
  const authority = useQuery(appAccessAtom({ organization, app: appId }));
  const newFormat =
    Option.isSome(query.data) &&
    (hasDeclaredAccounts(query.data.value) || isNewFormat(query.data.value));
  const facts = useQuery(
    appsHost && newFormat ? appHostFactsAtom({ organization, app: appId }) : todaysFormat,
  );
  const nextFormat = Option.isSome(facts.data) && facts.data.value.format === "next";
  const defaultView =
    nextFormat || (requestedView !== "runs" && requestedView !== "calls")
      ? requestedView
      : "overview";
  const needsSetup = Option.isSome(facts.data) ? facts.data.value.needsSetup : null;
  const access = Option.getOrUndefined(authority.data);
  const canManage = access?.canManage === true,
    canUse = access?.canUse === true;
  const listed = useAtomValue(listedAppAtom(organization)(appId))?.entry;
  const screenRecord = app ?? (AsyncResult.isFailure(query.result) ? undefined : listed?.app);
  const screenAccess =
    access ?? (AsyncResult.isFailure(authority.result) ? undefined : listed?.access);
  const screenTab = appScreenTab(screenRecord, screenAccess, {
    app: AsyncResult.isFailure(query.result),
    access: AsyncResult.isFailure(authority.result),
  });
  const screenApp = screenTab === "present" ? screenRecord : undefined;
  const selectedView: AppView | undefined =
    view === undefined && tool === undefined
      ? screenTab === "present"
        ? "app"
        : screenTab === "pending"
          ? undefined
          : defaultView
      : defaultView;
  const accessPendingReason = AsyncResult.isFailure(authority.result)
    ? "App access could not be checked. Retry the access request."
    : "Checking app access…";
  const manageReason =
    access === undefined
      ? accessPendingReason
      : canManage
        ? undefined
        : "Only the app creator and organization admins can manage this app.";
  const sourceReason =
    access === undefined
      ? accessPendingReason
      : canManage
        ? undefined
        : "Only the app creator and organization admins can view app source and versions.";
  const missing = (forEveryone: boolean) => (
    <div className="space-y-3 p-5 text-sm text-muted-foreground">
      <p>
        {!forEveryone
          ? "Link an account in Accounts to start using this app."
          : canManage
            ? "This app needs an account linked for everyone. Link one under App accounts in Accounts."
            : "This app needs an account linked for everyone. Ask someone who can edit this app to link one."}
      </p>
      <Button variant="outline" size="sm" asChild>
        <Link
          to="/org/$organizationSlug/apps/$appId"
          params={{ organizationSlug, appId }}
          search={{ view: "accounts" }}
        >
          Go to Accounts
        </Link>
      </Button>
    </div>
  );
  const pending = (
    <AppDetailLoading
      view={selectedView}
      app={screenRecord}
      selectedTool={tool}
      canEdit={access === undefined ? undefined : canManage}
    />
  );
  return (
    <AppDetailLayout
      key={appId}
      app={screenRecord}
      view={selectedView}
      {...(nextFormat ? { shown: newFormatSections } : {})}
      canInspectSource={canManage}
      appScreen={screenTab}
      sourceDisabledReason={sourceReason}
      back={
        <Link
          to="/org/$organizationSlug/apps"
          params={{ organizationSlug }}
          aria-label="Back to apps"
        >
          <HugeiconsIcon icon={ArrowLeft02Icon} size={15} aria-hidden />
          Apps
        </Link>
      }
      actions={
        app === undefined || access === undefined ? (
          <Skeleton className="h-9 w-28 max-[740px]:h-11" />
        ) : (
          <>
            {canUse && openApp?.(app)}
            {canManage && (role === "owner" || role === "admin") ? (
              <PublishApp app={app} atoms={appManagement(organization)} Failure={HostedFailure} />
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabledReason={
                  role === undefined
                    ? "Checking organization access…"
                    : role === "owner" || role === "admin"
                      ? manageReason
                      : "Only organization owners and admins can publish apps."
                }
              >
                Publish
              </Button>
            )}
          </>
        )
      }
    >
      <div className={selectedView === "app" ? "flex min-h-0 flex-1" : "hidden"}>
        {screenApp !== undefined ? (
          <AppScreen app={screenApp} active={selectedView === "app"} />
        ) : selectedView === "app" ? (
          <QueryResult
            result={allResults({ access: authority.result, current: query.result })}
            Failure={HostedFailure}
            retry={() => {
              authority.refresh();
              query.refresh();
            }}
            pending={pending}
          >
            {() =>
              canUse ? (
                <NoAppScreen />
              ) : (
                <p className="p-5 text-sm text-muted-foreground">
                  This app is not shared with you. You can manage its settings.
                </p>
              )
            }
          </QueryResult>
        ) : null}
      </div>
      {needsSetup !== null && (
        <AppSetupNotice message={needsSetup.message} settings={needsSetup.settings} />
      )}
      {selectedView === undefined ? (
        pending
      ) : selectedView !== "app" && (appWideViews.has(selectedView) || !canUse) ? (
        <QueryResult
          result={allResults({ access: authority.result, current: query.result })}
          Failure={HostedFailure}
          retry={() => {
            authority.refresh();
            query.refresh();
          }}
          pending={pending}
        >
          {({ current }) => {
            if (selectedView === "settings")
              return (
                <AppSettings
                  app={current}
                  copyAction={
                    nextFormat ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabledReason="Copying an app built with apps 2 or later is not supported yet."
                      >
                        Make a copy
                      </Button>
                    ) : canManage ? (
                      <CopyApp
                        key={current.id}
                        Failure={HostedFailure}
                        app={current}
                        atoms={appManagement(organization)}
                        onApp={(get, saved) => acknowledgeApp(get, organization, saved)}
                        onCopied={(copy) =>
                          navigate({
                            to: "/org/$organizationSlug/apps/$appId",
                            params: { organizationSlug, appId: copy.id },
                            search: { view: "source" },
                          })
                        }
                      />
                    ) : (
                      <Button variant="outline" size="sm" disabledReason={manageReason}>
                        Make a copy
                      </Button>
                    )
                  }
                  renameAction={
                    canManage ? (
                      <AppRename app={current} />
                    ) : (
                      <Button variant="outline" size="sm" disabledReason={manageReason}>
                        Rename
                      </Button>
                    )
                  }
                  deleteAction={
                    canManage ? (
                      <DeleteApp app={current} />
                    ) : (
                      <Button variant="destructive" size="sm" disabledReason={manageReason}>
                        Delete app
                      </Button>
                    )
                  }
                >
                  <section className="rounded-lg border p-5">
                    <AppAccessSettings app={current.id} />
                  </section>
                  {nextFormat && (
                    <HostedNewFormatSettings
                      app={current.id}
                      canManage={canManage}
                      manageReason={manageReason ?? ""}
                    />
                  )}
                  {canUse && <AppDesktopSettings app={current} />}
                </AppSettings>
              );
            if (
              selectedView === "source" ||
              selectedView === "history" ||
              selectedView === "versions"
            )
              return !canManage ? (
                <p className="p-5 text-sm text-muted-foreground">
                  The app creator and organization admins can inspect app source.
                </p>
              ) : selectedView === "versions" ? (
                <AppVersions key={current.id} app={current} />
              ) : (
                <AppSource key={current.id} app={current} view={selectedView} />
              );
            return (
              <p className="p-5 text-sm text-muted-foreground">
                This app is not shared with you. You can manage its settings.
              </p>
            );
          }}
        </QueryResult>
      ) : selectedView !== "app" ? (
        <QueryResult
          result={allResults({
            access: authority.result,
            current: query.result,
            inventory: inventory.result,
            appRows: appLinks.result,
            userRows: userLinks.result,
          })}
          Failure={HostedFailure}
          retry={() => {
            authority.refresh();
            query.refresh();
            inventory.refresh();
            appLinks.refresh();
            userLinks.refresh();
          }}
          pending={pending}
        >
          {({ current, inventory, appRows, userRows }) => {
            const linked = {
              app: withSummaries(appRows, inventory.accounts),
              user: withSummaries(userRows, inventory.accounts),
            };
            const requirements = requirementAccounts(current, linked);
            const ready = missingRequirements(requirements).length === 0;
            const version = activeId(current) ?? undefined;
            const gate = (children: ReactNode) =>
              ready
                ? children
                : missing(
                    missingRequirements(requirements).some(
                      (entry) => entry.requirement.scope === "app",
                    ),
                  );
            if (selectedView === "skills")
              return gate(
                <AppSkills
                  canEdit={canManage}
                  app={current}
                  bindings={appBrowserBindings(organization, current)}
                  Failure={HostedFailure}
                  editing={
                    canManage
                      ? {
                          atoms: appManagement(organization),
                          onDirty: setSkillDirty,
                          onApp: (get, saved) => acknowledgeApp(get, organization, saved),
                        }
                      : undefined
                  }
                />,
              );
            if (selectedView === "tools")
              return gate(<AppTools app={current} requirements={requirements} selected={tool} />);
            if (selectedView === "runs")
              return (
                <HostedAppRuns organization={organization} app={current.id} canManage={canManage} />
              );
            if (selectedView === "calls")
              return (
                <AppCalls
                  calls={hostedCallsAtom({ organization, app: current.id })}
                  trace={(trace) => hostedTraceAtom({ organization, app: current.id, trace })}
                  Failure={RecordsFailure}
                />
              );
            if (selectedView === "workflows")
              return gate(<AppResources app={current} view="workflows" />);
            if (selectedView === "webhooks") return <AppResources app={current} view="webhooks" />;
            if (selectedView === "schedules") {
              return userId === undefined ? (
                <AppSchedulesLoading />
              ) : (
                <AppSchedules
                  app={current}
                  canEdit={canManage}
                  actor={userId}
                  bindings={scheduleBindings({ organization, app: current.id }, true, canManage)}
                  Failure={HostedFailure}
                />
              );
            }
            const previewEmpty = (
              <p className="py-5 text-sm text-muted-foreground">
                Link an account in Accounts to load this preview.
              </p>
            );
            if (selectedView === "overview")
              return (
                <AppOverview
                  app={current}
                  entries={
                    <AppOverviewEntries
                      app={current}
                      bindings={appBrowserBindings(organization, current)}
                      {...(nextFormat ? { workflowsView: "runs" as const } : {})}
                      workflows={
                        nextFormat ? (
                          <AppRunsPreview
                            runs={hostedRunsAtom({ organization, app: current.id })}
                            Failure={RecordsFailure}
                          />
                        ) : (
                          <AppWorkflowPreview
                            empty={previewEmpty}
                            Failure={HostedFailure}
                            sources={
                              ready
                                ? [
                                    {
                                      key: String(version),
                                      query: appBrowserBindings(organization, current).workflows,
                                    },
                                  ]
                                : []
                            }
                          />
                        )
                      }
                      Failure={HostedFailure}
                    />
                  }
                  accounts={
                    nextFormat ? (
                      <AppHostOverviewAccounts
                        accounts={hostedAppAccountsAtom(current.id)}
                        Failure={RecordsFailure}
                      />
                    ) : (
                      <AppOverviewAccounts app={current} requirements={requirements} />
                    )
                  }
                  tools={
                    <AppOverviewTools
                      app={current}
                      Failure={HostedFailure}
                      empty={previewEmpty}
                      accountsNeeded={
                        emptyManyRequirements(requirements).length === requirements.length &&
                        requirements.length > 0
                      }
                      sources={
                        ready
                          ? [
                              {
                                key: String(version),
                                query: toolsAtom({ organization, app: current.id, version }),
                              },
                            ]
                          : []
                      }
                    />
                  }
                  sourceDisabledReason={sourceReason}
                  source={
                    canManage ? (
                      <QueryView
                        query={appManagement(organization).authoring(current.id)}
                        Failure={HostedFailure}
                        pending={<OverviewCardLoading label="Loading source preview" />}
                      >
                        {(source) => <AppOverviewSource source={source} />}
                      </QueryView>
                    ) : (
                      <p className="py-5 text-sm text-muted-foreground">Source is restricted.</p>
                    )
                  }
                />
              );
            if (nextFormat)
              return (
                <HostedNewFormatAccounts
                  app={current.id}
                  canManage={canManage}
                  manageReason={manageReason ?? ""}
                />
              );
            return (
              <div className="max-w-3xl space-y-4 p-5 max-[740px]:p-4">
                <AppAccounts
                  app={current}
                  appLinks={linked.app}
                  userLinks={linked.user}
                  canManage={canManage}
                  accounts={inventory.accounts}
                  redirectUri={inventory.accountSetup.redirectUri}
                />
              </div>
            );
          }}
        </QueryResult>
      ) : null}
    </AppDetailLayout>
  );
}

function DeleteApp({ app }: { readonly app: App }) {
  const { organization, slug: organizationSlug } = useOrganizationRoute();
  const remove = useAtomSet(removeAppAtom({ organization, app: app.id }), { mode: "promiseExit" });
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        setError(undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="destructive" size="sm">
          Delete app
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[440px]">
        <DialogTitle>Delete app?</DialogTitle>
        <p className="text-sm font-medium">{app.name}</p>
        <DialogDescription>
          This permanently removes the app and its saved data. Connected accounts and copies
          installed by others are kept.
          {isNewFormat(app)
            ? " It is removed at once; its files and data are cleaned up shortly after."
            : ""}
        </DialogDescription>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            loading={pending}
            onClick={async () => {
              setPending(true);
              setError(undefined);
              const result = await remove();
              setPending(false);
              if (Exit.isFailure(result)) setError(appError(result.cause));
              else {
                await navigate({ to: "/org/$organizationSlug/apps", params: { organizationSlug } });
              }
            }}
          >
            Delete app
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AppRename({ app }: { readonly app: App }) {
  const { organization } = useOrganizationRoute();
  const rename = useAtomSet(renameAppAtom({ organization, app: app.id }), { mode: "promiseExit" });
  return <RenameApp<HostedError> app={app} Failure={HostedFailure} rename={rename} />;
}
