import { usePreload } from "@executor-js/ui/dashboard/context";
import { AppAccounts } from "./app-accounts.tsx";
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
import { appAccessAtom, useListedApp } from "../../contracts/resource-access.ts";
import {
  emptyManyRequirements,
  type AccountSummary,
  type AppView,
} from "@executor-js/ui/contracts/dashboard";
import { AppSchedulesLoading } from "@executor-js/ui/dashboard/schedules";
import { scheduleBindings } from "../../contracts/schedules.ts";
import { sessionAtom } from "../../contracts/auth.ts";
import { membersAtom } from "../../contracts/organization.ts";
import { AppDetailLoading, OverviewCardLoading } from "@executor-js/ui/dashboard/app-loading";
import { type Cause, Exit, Option, Schema } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { HostedFailure, useDashboardAtoms } from "../components/dashboard-bindings.tsx";
import { dashboardAtoms } from "../../contracts/dashboard-bindings.ts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AccountConnectionId, AppId, type App, activeId, isNewFormat } from "@executor-js/sdk";
import { Link, useBlocker, useNavigate, useRouter } from "@tanstack/react-router";
import { lazy, useState, type ComponentProps, type ReactNode } from "react";
import { SplitViewBoundary } from "@executor-js/dashboard-start/split-views";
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
import {
  AutomaticUpdates,
  AutomaticUpdatesSection,
} from "@executor-js/ui/dashboard/automatic-updates";
import { ReservedActions } from "@executor-js/ui/dashboard/desktop-app";
import { AfterReads } from "@executor-js/ui/dashboard/after-reads";
import { useLate } from "@executor-js/ui/hooks/late";
import { groupsAtom } from "../../contracts/groups.ts";
import { AppDetailLayout } from "@executor-js/ui/dashboard/app-detail";
import type { RunDetailView } from "@executor-js/ui/dashboard/app-runs";
import { RunsPreviewLoading } from "@executor-js/ui/dashboard/app-browser-loading";
import { useDeletingApp } from "@executor-js/ui/hooks/deleting-app";
import { AppDeleting } from "@executor-js/ui/dashboard/app-deleting";
import { AppSetupNotice } from "@executor-js/ui/dashboard/app-setup-notice";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import {
  appSetupAtom,
  noAppSetupAtom,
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
import { toolsAtom } from "../../contracts/tools.ts";
import {
  liveAppAtom,
  acknowledgeApp,
  appError,
  removeAppAtom,
  renameAppAtom,
  automaticUpdatesAtom,
  setAutomaticUpdatesAtom,
} from "../../contracts/apps.ts";
import {
  type OrganizationPageReads,
  useOrganization,
  useOrganizationRoute,
} from "../components/organization.tsx";
import { AppTools } from "./app-tools.tsx";
import { AppDesktopSettings } from "./app-sign-in.tsx";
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
    default: module.AppSkills<HostedError>,
  })),
);
const AppSchedules = lazy(() =>
  import("@executor-js/ui/dashboard/schedules").then((module) => ({
    default: module.AppSchedules<HostedError>,
  })),
);
const AppRuns = lazy(() =>
  import("@executor-js/ui/dashboard/app-runs").then((module) => ({
    default: module.AppRuns<HostedError>,
  })),
);
const AppRunsPreview = lazy(() =>
  import("@executor-js/ui/dashboard/app-runs").then((module) => ({
    default: module.AppRunsPreview<HostedError>,
  })),
);
const AppCalls = lazy(() =>
  import("@executor-js/ui/dashboard/app-calls").then((module) => ({
    default: module.AppCalls<HostedError>,
  })),
);
const AppSource = lazy(() =>
  import("./app-source.tsx").then((module) => ({ default: module.AppSource })),
);
const AppVersions = lazy(() =>
  import("./app-source.tsx").then((module) => ({ default: module.AppVersions })),
);

export const appDetailPageReads: OrganizationPageReads = (organization, params) =>
  Option.match(Schema.decodeUnknownOption(AppId)(params.appId), {
    onNone: () => [],
    onSome: (app) => [
      dashboardAtoms(organization).inventory,
      liveAppAtom({ organization, app }),
      appLinksAtom({ organization, app }),
      userLinksAtom({ organization, app }),
      appAccessAtom({ organization, app }),
    ],
  });

const appWideViews: ReadonlySet<AppView> = new Set(["settings", "versions", "source", "history"]);

const noLinks = Atom.make(AsyncResult.success<ReadonlyArray<AppAccountLink>>([]));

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
  const cancel = useSettled(useAtomSet(hostedCancelRunAtom, { mode: "promise" }));
  const rerun = useSettled(useAtomSet(hostedRerunRunAtom, { mode: "promise" }));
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
  app: opened,
  canManage,
  manageReason,
}: {
  readonly app: App;
  readonly canManage: boolean;
  readonly manageReason: string;
}) {
  const { slug: organizationSlug } = useOrganizationRoute();
  const navigate = useNavigate();
  const connect = useSettled(useAtomSet(hostedConnectAccountAtom, { mode: "promise" }));
  const link = useSettled(useAtomSet(hostedLinkAccountAtom, { mode: "promise" }));
  const unlink = useSettled(useAtomSet(hostedUnlinkAccountAtom, { mode: "promise" }));
  const check = useSettled(useAtomSet(hostedCheckAccountAtom, { mode: "promise" }));
  const retryHook = useSettled(useAtomSet(hostedRetryHookAtom, { mode: "promise" }));
  const app = opened.id;
  const keys = appPageKeys(app);
  return (
    <AppHostAccounts
      app={opened}
      accounts={hostedAppAccountsAtom(app)}
      Failure={HostedFailure}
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

const executorPackage = "@executor.sh/executor";

type HostedAppSettingsProps = Omit<
  ComponentProps<typeof AppSettings>,
  "updates" | "independent"
> & {
  readonly manageReason: string | undefined;
};

function HostedCatalogAppSettings({ manageReason, ...settings }: HostedAppSettingsProps) {
  const { organization } = useOrganizationRoute();
  const key = { organization, app: settings.app.id };
  usePreload(...(settings.after ?? []));
  const { result, data, refresh } = useQuery(automaticUpdatesAtom(key));
  const save = useSettled(useAtomSet(setAutomaticUpdatesAtom(key), { mode: "promiseExit" }));
  const [wanted, setWanted] = useState<boolean>();
  const [failure, setFailure] = useState<Cause.Cause<HostedError>>();
  const state = Option.getOrUndefined(data)?.state;
  const change = async (enabled: boolean) => {
    setWanted(enabled);
    setFailure(undefined);
    const saved = await save(enabled);
    setWanted(undefined);
    if (Exit.isFailure(saved)) setFailure(saved.cause);
  };
  return (
    <AppSettings
      {...settings}
      independent={state === null}
      updates={
        state === undefined ? (
          AsyncResult.isFailure(result) && (
            <AutomaticUpdatesSection>
              <div className="mt-3">
                <HostedFailure cause={result.cause} retry={refresh} />
              </div>
            </AutomaticUpdatesSection>
          )
        ) : state === null ? undefined : (
          <AutomaticUpdates
            state={wanted === undefined ? state : wanted ? "on" : "off"}
            saving={wanted !== undefined}
            failure={failure && <HostedFailure cause={failure} />}
            disabledReason={manageReason}
            onEnabledChange={(enabled) => void change(enabled)}
          />
        )
      }
    />
  );
}

function HostedAppSettings({
  automaticUpdates,
  ...props
}: HostedAppSettingsProps & { readonly automaticUpdates: boolean }) {
  if (automaticUpdates) return <HostedCatalogAppSettings key={props.app.id} {...props} />;
  const { manageReason: _manageReason, ...settings } = props;
  return <AppSettings {...settings} />;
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
  const save = useSettled(useAtomSet(hostedSetSettingAtom, { mode: "promise" }));
  const check = useSettled(useAtomSet(hostedCheckSettingAtom, { mode: "promise" }));
  const keys = appPageKeys(app);
  return (
    <AppHostSettings
      settings={hostedAppSettingsAtom(app)}
      Failure={HostedFailure}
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
  const unread = AsyncResult.isInitial(members);
  const late = useLate(unread);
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
      Failure={HostedFailure}
      people={{
        loading: unread && !late,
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
  automaticUpdates = false,
}: {
  readonly appId: AppId;
  readonly view?: AppView | undefined;
  readonly tool?: string | undefined;
  readonly openApp?: (app: App, likely: boolean) => ReactNode;
  readonly automaticUpdates?: boolean;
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
  const listed = useListedApp(organization, appId);
  const app = Option.isSome(query.data)
    ? query.data.value
    : ((Option.isSome(inventory.data)
        ? inventory.data.value.apps.find((item) => item.id === appId)
        : undefined) ?? listed.app);
  const nextFormat = app !== undefined && isNewFormat(app);
  const requestedView = view ?? (tool === undefined ? "overview" : "tools");
  const appLinks = useQuery(nextFormat ? noLinks : appLinksAtom({ organization, app: appId }));
  const userLinks = useQuery(nextFormat ? noLinks : userLinksAtom({ organization, app: appId }));
  const session = useAtomValue(sessionAtom);
  const userId = AsyncResult.isSuccess(session) ? session.value?.user.id : undefined;
  const authority = useQuery(appAccessAtom({ organization, app: appId }));
  const setup = useQuery(nextFormat ? appSetupAtom({ organization, app: appId }) : noAppSetupAtom);
  const selectedView =
    app === undefined || nextFormat || (requestedView !== "runs" && requestedView !== "calls")
      ? requestedView
      : "overview";
  const needsSetup = Option.getOrElse(setup.data, () => listed.needsSetup);
  const likelyPage = nextFormat && needsSetup === null;
  const access = Option.getOrUndefined(authority.data);
  const canManage = access?.canManage === true,
    canUse = access?.canUse === true;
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
  const origin = app?.copiedFrom?.name;
  const updatable =
    automaticUpdates && origin?.startsWith("@executor.sh/") === true && origin !== executorPackage;
  const updatesReads = updatable ? [automaticUpdatesAtom({ organization, app: appId })] : [];
  const settingsReads = [
    ...updatesReads,
    groupsAtom(organization),
    ...(nextFormat ? [hostedAppSettingsAtom(appId)] : []),
  ];
  const pending = (
    <AppDetailLoading
      view={selectedView}
      app={app}
      selectedTool={tool}
      canEdit={access === undefined ? undefined : canManage}
      filterRuns={canManage}
    />
  );
  const deleting = useDeletingApp(appId, app, query.result);
  const back = (
    <Link to="/org/$organizationSlug/apps" params={{ organizationSlug }} aria-label="Back to apps">
      <HugeiconsIcon icon={ArrowLeft02Icon} size={15} aria-hidden />
      Apps
    </Link>
  );
  if (deleting !== undefined)
    return (
      <AppDetailLayout
        key={appId}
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
      key={appId}
      app={app}
      view={selectedView}
      canInspectSource={canManage}
      sourceDisabledReason={sourceReason}
      back={back}
      actions={
        app === undefined || access === undefined ? (
          <>
            {likelyPage && <ReservedActions label="Checking the app's page" />}
            <Skeleton className="h-9 w-21 max-[740px]:h-11" />
          </>
        ) : (
          <>
            {canUse && openApp?.(app, likelyPage)}
            {app.copiedFrom?.name === executorPackage ? null : canManage &&
              (role === "owner" || role === "admin") ? (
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
      {needsSetup !== null && (
        <AppSetupNotice message={needsSetup.message} settings={needsSetup.settings} />
      )}
      <SplitViewBoundary view={selectedView} fallback={<TabLoading>{pending}</TabLoading>}>
        {appWideViews.has(selectedView) || !canUse ? (
          <QueryResult
            result={allResults({
              access: authority.result,
              current: query.result,
            })}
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
                  <HostedAppSettings
                    app={current}
                    automaticUpdates={updatable}
                    manageReason={canManage ? undefined : manageReason}
                    afterUpdates={updatesReads}
                    after={settingsReads}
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
                    <AfterReads reads={updatesReads}>
                      <section className="rounded-lg border p-5">
                        <AppAccessSettings app={current.id} />
                      </section>
                    </AfterReads>
                    {nextFormat && (
                      <AfterReads reads={[...updatesReads, groupsAtom(organization)]}>
                        <HostedNewFormatSettings
                          app={current.id}
                          canManage={canManage}
                          manageReason={manageReason ?? ""}
                        />
                      </AfterReads>
                    )}
                    <AfterReads reads={settingsReads}>
                      {canUse && <AppDesktopSettings app={current} />}
                    </AfterReads>
                  </HostedAppSettings>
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
        ) : (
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
                  <HostedAppRuns
                    organization={organization}
                    app={current.id}
                    canManage={canManage}
                  />
                );
              if (selectedView === "calls")
                return (
                  <AppCalls
                    calls={hostedCallsAtom({ organization, app: current.id })}
                    trace={(trace) => hostedTraceAtom({ organization, app: current.id, trace })}
                    Failure={HostedFailure}
                  />
                );
              if (selectedView === "workflows")
                return gate(<AppResources app={current} view="workflows" />);
              if (selectedView === "webhooks")
                return <AppResources app={current} view="webhooks" canManage={canManage} />;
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
                            <SplitViewBoundary view="runs" fallback={<RunsPreviewLoading />}>
                              <AppRunsPreview
                                runs={hostedRunsAtom({ organization, app: current.id })}
                                Failure={HostedFailure}
                              />
                            </SplitViewBoundary>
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
                          app={current}
                          accounts={hostedAppAccountsAtom(current.id)}
                          Failure={HostedFailure}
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
                    app={current}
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
        )}
      </SplitViewBoundary>
    </AppDetailLayout>
  );
}

function DeleteApp({ app }: { readonly app: App }) {
  const { organization, slug: organizationSlug } = useOrganizationRoute();
  const remove = useSettled(
    useAtomSet(removeAppAtom({ organization, app: app.id }), { mode: "promiseExit" }),
  );
  const navigate = useNavigate();
  const router = useRouter();
  const leavable = isNewFormat(app);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending && !leavable) return;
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
          {pending && leavable
            ? "Deleting… You can leave this page."
            : leavable
              ? "This permanently removes the app and its saved data. Connected accounts and copies installed by others are kept. The app stops at once. With many files, deleting them all can take several minutes."
              : "This permanently removes the app and its saved data. Connected accounts and copies installed by others are kept."}
        </DialogDescription>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending && !leavable} onClick={() => setOpen(false)}>
            {pending && leavable ? "Close" : "Cancel"}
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
              else if (router.state.location.pathname.includes(app.id)) {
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
  const rename = useSettled(
    useAtomSet(renameAppAtom({ organization, app: app.id }), { mode: "promiseExit" }),
  );
  return <RenameApp<HostedError> app={app} Failure={HostedFailure} rename={rename} />;
}
