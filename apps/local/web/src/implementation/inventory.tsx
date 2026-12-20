import { Skeleton } from "@executor-js/ui/components/skeleton";
import { useAtomValue } from "@effect/atom-react";
import type { DashboardOverview } from "@executor-js/local-server/contracts";
import { Link, Outlet, useMatches, useLocation } from "@tanstack/react-router";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { createContext, useContext } from "react";
import { overviewAtom } from "../contracts/api.ts";
import { useHeldWhileSplitViewsDraw } from "@executor-js/dashboard-start/split-views";
import { InventoryPageSkeleton } from "@executor-js/ui/dashboard/loading";
import { AppDetailPending } from "@executor-js/ui/dashboard/app-loading";
import { parseAppSearch } from "../contracts/navigation.ts";

const OverviewContext = createContext<DashboardOverview | undefined>(undefined);

export function InventoryLayout() {
  const location = useLocation();
  const result = useAtomValue(overviewAtom);
  const data = AsyncResult.value(result);
  const overview = useHeldWhileSplitViewsDraw(location.href, Option.getOrUndefined(data));
  const section = useMatches({ select: (matches) => matches.at(-1)?.staticData.section });
  if (overview !== undefined)
    return (
      <OverviewContext value={overview}>
        <Outlet />
      </OverviewContext>
    );
  if (AsyncResult.isFailure(result)) return null;
  if (/^\/apps\/app_[^/]+\/?$/.test(location.pathname)) {
    const search = parseAppSearch(location.search);
    return (
      <AppDetailPending
        view={search.view ?? (search.tool === undefined ? "overview" : "tools")}
        selectedTool={search.tool}
        accountAction={<Skeleton className="h-9 w-36 max-[740px]:h-11" />}
        back={<Link to="/apps">Apps</Link>}
      />
    );
  }
  return <InventoryPageSkeleton kind={section === "accounts" ? "accounts" : "apps"} />;
}

export function useOverview(): DashboardOverview {
  const overview = useContext(OverviewContext);
  if (overview === undefined) throw new Error("Inventory route must enclose this page");
  return overview;
}
