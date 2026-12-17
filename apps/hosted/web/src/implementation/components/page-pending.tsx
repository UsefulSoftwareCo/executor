import type { ReactNode } from "react";
import { OrganizationSettingsPending } from "./organization-settings-pending.tsx";
import { AddAppBack } from "./add-app.tsx";
import { Skeleton } from "@executor-js/ui/components/skeleton";
import { ActivityPending } from "@executor-js/ui/dashboard/activity";
import { AppDetailPending } from "@executor-js/ui/dashboard/app-loading";
import { PageFrame, PageHeader } from "@executor-js/ui/dashboard/page";
import { parseToolCallSearch } from "@executor-js/ui/contracts/tool-calls";
import {
  parseAppSearch,
  parseOrganizationSearch,
  type OrganizationTab,
} from "../../contracts/navigation.ts";
import { Link, useLocation } from "@tanstack/react-router";
import {
  ApprovalCardPending,
  ApprovalsPending,
  CatalogPageSkeleton,
  InventoryPageSkeleton,
  LoadingAnnouncement,
  PageSkeleton,
  WebhookSetupFrame,
  WebhookSetupLoading,
} from "@executor-js/ui/dashboard/loading";

export const groupsTitle = "Groups";
export const groupsDescription = "Organize the people in your team.";

export function GroupsFrame({ children }: { readonly children: ReactNode }) {
  return (
    <PageFrame>
      <PageHeader title={groupsTitle} description={groupsDescription} />
      {children}
    </PageFrame>
  );
}

export function GroupsLoading() {
  return (
    <div
      role="status"
      aria-label="Loading groups"
      className="min-h-48 rounded-lg border bg-muted/30 p-5 text-sm text-muted-foreground"
    >
      Loading groups…
    </div>
  );
}

export const filesTitle = "Files";
export const filesDescription = "Files your apps keep for this organization.";

export function FilesFrame({ children }: { readonly children: ReactNode }) {
  return (
    <PageFrame>
      <PageHeader title={filesTitle} description={filesDescription} />
      {children}
    </PageFrame>
  );
}

export function FilesLoading() {
  return (
    <div
      role="status"
      aria-label="Loading files"
      className="min-h-48 rounded-lg border bg-muted/30 p-5 text-sm text-muted-foreground"
    >
      Loading files…
    </div>
  );
}

export function ScheduledApprovalFrame({
  organizationSlug,
  children,
}: {
  readonly organizationSlug: string;
  readonly children: ReactNode;
}) {
  return (
    <main className="mx-auto w-full max-w-2xl p-4 md:p-6">
      <Link
        to="/org/$organizationSlug/approvals"
        params={{ organizationSlug }}
        className="mb-4 inline-flex text-sm text-muted-foreground"
      >
        Back to approvals
      </Link>
      {children}
    </main>
  );
}

export function UnknownPagePending({ fullScreen = false }: { readonly fullScreen?: boolean }) {
  return (
    <div className={fullScreen ? "min-h-dvh" : "min-h-64"}>
      <LoadingAnnouncement>Loading page…</LoadingAnnouncement>
    </div>
  );
}

export function PagePending({
  pathname: destination,
  organizationExtraTabs,
}: {
  readonly pathname?: string;
  readonly organizationExtraTabs?: ReadonlyArray<{
    readonly id: OrganizationTab;
    readonly label: string;
    readonly content: ReactNode;
  }>;
} = {}) {
  const location = useLocation();
  const pathname = destination ?? location.pathname;
  const search = location.search;
  const [root, organizationSlug, page, item, action] = pathname.split("/").filter(Boolean);
  if (root !== "org" || organizationSlug === undefined) return <UnknownPagePending fullScreen />;

  if (page === "apps" && item?.startsWith("app_") && (action === undefined || action === "setup")) {
    const selected = parseAppSearch(search);
    return (
      <AppDetailPending
        view={
          action === "setup"
            ? "accounts"
            : (selected.view ?? (selected.tool === undefined ? "overview" : "tools"))
        }
        actions={<Skeleton className="h-9 w-28 max-[740px]:h-11" />}
        selectedTool={action === "setup" ? undefined : selected.tool}
        back={
          <Link to="/org/$organizationSlug/apps" params={{ organizationSlug }}>
            Apps
          </Link>
        }
      />
    );
  }
  if (page === "apps" && item === undefined)
    return (
      <InventoryPageSkeleton
        kind="apps"
        action={<Skeleton className="h-9 w-22 rounded-md" aria-label="Loading app actions" />}
      />
    );
  if (page === "accounts" && item === undefined) return <InventoryPageSkeleton kind="accounts" />;
  if (page === "settings")
    return (
      <OrganizationSettingsPending
        tab={parseOrganizationSearch(search).tab}
        extraTabs={organizationExtraTabs}
      />
    );
  if (page === "approvals")
    return item === undefined ? (
      <ApprovalsPending />
    ) : (
      <ScheduledApprovalFrame organizationSlug={organizationSlug}>
        <ApprovalCardPending />
      </ScheduledApprovalFrame>
    );
  if (page === "groups")
    return (
      <GroupsFrame>
        <GroupsLoading />
      </GroupsFrame>
    );
  if (page === "activity") return <ActivityPending search={parseToolCallSearch(search)} />;
  if (page === "webhooks")
    return (
      <WebhookSetupFrame>
        <WebhookSetupLoading />
      </WebhookSetupFrame>
    );
  if (page === undefined) return <PageSkeleton title="Home" />;
  if (page === "apps" && item === "add" && action === undefined)
    return <CatalogPageSkeleton back={<AddAppBack organizationSlug={organizationSlug} />} />;
  if (page === "apps" && item === "add") return <PageSkeleton title="App catalog" />;
  if (page === "accounts") return <PageSkeleton title="Account" />;
  if (page === "apps") return <PageSkeleton title="App" />;
  if (page === "connect") return <PageSkeleton title="Connections" />;

  return <UnknownPagePending />;
}
