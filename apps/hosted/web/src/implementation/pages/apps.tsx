import { useMemo } from "react";
import { useAtom } from "@effect/atom-react";
import { Option } from "effect";
import { HostedFailure } from "../components/dashboard-bindings.tsx";
import { AppsPage as SharedPage } from "@executor-js/ui/dashboard/apps";
import { AppCardSkeleton } from "@executor-js/ui/dashboard/loading";
import { Button } from "@executor-js/ui/components/button";
import { EmptyState } from "@executor-js/ui/dashboard/empty-state";
import { Popover, PopoverContent, PopoverTrigger } from "@executor-js/ui/components/popover";
import { HugeiconsIcon } from "@hugeicons/react";
import { FilterHorizontalIcon } from "@hugeicons/core-free-icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@executor-js/ui/components/select";
import { useQuery } from "@executor-js/ui/dashboard/context";
import { useSettling } from "@executor-js/ui/hooks/settle";
import { Link } from "@tanstack/react-router";
import { type OrganizationPageReads, useOrganizationRoute } from "../components/organization.tsx";
import { createAppListAtoms, resourceInventoryAtom } from "../../contracts/resource-access.ts";
import { groupsAtom } from "../../contracts/groups.ts";
import { usePreload } from "@executor-js/ui/dashboard/context";
import { AddAppMenu } from "../components/add-app.tsx";
import { appsWaitingForSetupAtom } from "../../contracts/apps-host.ts";
import { Atom, AsyncResult } from "effect/reactivity";
import { isNewFormat } from "@executor-js/sdk";

export const appsPageReads: OrganizationPageReads = (organization) => [
  groupsAtom(organization),
  resourceInventoryAtom(organization),
];

export function AppsPage({ appsHost = false }: { readonly appsHost?: boolean } = {}) {
  const { organization, slug: organizationSlug } = useOrganizationRoute();
  const listed = useMemo(() => createAppListAtoms(organization), [organization]);
  const atoms = useMemo(
    () =>
      appsHost
        ? {
            ...listed,
            query: Atom.readable(
              (get) => {
                const inventory = get(listed.query);
                if (
                  !AsyncResult.isSuccess(inventory) ||
                  !inventory.value.apps.some((app) => isNewFormat(app))
                )
                  return inventory;
                const waiting = get(appsWaitingForSetupAtom(organization));
                return AsyncResult.map(inventory, (found) =>
                  AsyncResult.isSuccess(waiting) ? { ...found, setup: waiting.value.apps } : found,
                );
              },
              (refresh) => {
                refresh(listed.query);
                refresh(appsWaitingForSetupAtom(organization));
              },
            ),
          }
        : listed,
    [appsHost, listed, organization],
  );
  const [{ view, group }, setFilters] = useAtom(atoms.filters);
  usePreload(...appsPageReads(organization, {}), atoms.query);
  const groups = useQuery(groupsAtom(organization));
  const { data } = useQuery(atoms.query);
  const installing = Option.isSome(data) && data.value.pendingApp;
  useSettling(installing);
  const activeFilters = Number(group !== "all") + Number(view !== "available");
  return (
    <SharedPage
      query={atoms.query}
      Failure={HostedFailure}
      pending={
        installing ? (
          <div role="status" aria-label="Installing app">
            <AppCardSkeleton />
          </div>
        ) : undefined
      }
      connect={
        <Button asChild variant="outline">
          <Link to="/org/$organizationSlug/connect" params={{ organizationSlug }}>
            Connect your agent
          </Link>
        </Button>
      }
      empty={
        <EmptyState
          title={
            group !== "all" || view === "managed"
              ? "No apps match these filters"
              : "No apps available"
          }
          action={
            group !== "all" || view === "managed" ? (
              <Button
                variant="outline"
                onClick={() => {
                  setFilters({ group: "all", view: "available" });
                }}
              >
                Clear filters
              </Button>
            ) : (
              <AddAppMenu />
            )
          }
        >
          {group !== "all" || view === "managed"
            ? "Choose another view to see your apps."
            : "Add an app or ask a teammate to share one with you."}
        </EmptyState>
      }
      action={<AddAppMenu />}
      filters={
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" className="relative w-full max-[600px]:w-11 max-[600px]:px-0">
              <HugeiconsIcon icon={FilterHorizontalIcon} size={16} aria-hidden />
              <span className="max-[600px]:sr-only">Filters</span>
              {activeFilters > 0 && (
                <span className="flex size-5 items-center justify-center rounded-full bg-secondary text-xs text-secondary-foreground max-[600px]:absolute max-[600px]:-top-1.5 max-[600px]:-right-1.5 max-[600px]:size-4 max-[600px]:text-[10px]">
                  {activeFilters}
                  <span className="sr-only"> active</span>
                </span>
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent aria-label="App filters" className="w-72 space-y-4">
            <div className="flex h-8 items-center justify-between gap-3">
              <h2 className="text-sm font-medium">Filters</h2>
              {activeFilters > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setFilters({ group: "all", view: "available" });
                  }}
                >
                  Reset
                </Button>
              )}
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">Group</p>
              <Select
                value={group}
                onValueChange={(group) => setFilters((current) => ({ ...current, group }))}
              >
                <SelectTrigger aria-label="Filter apps by group" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All apps</SelectItem>
                  <SelectItem value="private">Private apps</SelectItem>
                  {Option.isSome(groups.data) &&
                    groups.data.value.groups.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {group.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">Access</p>
              <Select
                value={view}
                onValueChange={(value) => {
                  if (value === "available" || value === "managed")
                    setFilters((current) => ({ ...current, view: value }));
                }}
              >
                <SelectTrigger aria-label="App list" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="available">Available to me</SelectItem>
                  <SelectItem value="managed">Manage apps</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </PopoverContent>
        </Popover>
      }
    />
  );
}
