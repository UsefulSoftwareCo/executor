import { Link } from "@tanstack/react-router";
import { Button } from "@executor-js/ui/components/button";
import { ActivityPage as SharedActivityPage } from "@executor-js/ui/dashboard/activity";
import type { ActivitySearchChange, ToolCallSearch } from "@executor-js/ui/contracts/tool-calls";
import { toolCallFiltersAtom, toolCallPageAtom } from "../../contracts/tool-calls.ts";
import { Failure } from "../components/common.tsx";

export function ActivityPage({
  search,
  onSearchChange,
}: {
  readonly search: ToolCallSearch;
  readonly onSearchChange: ActivitySearchChange;
}) {
  return (
    <SharedActivityPage
      search={search}
      onSearchChange={onSearchChange}
      page={toolCallPageAtom}
      filters={toolCallFiltersAtom}
      Failure={Failure}
      people={{ kind: "single-user" }}
      connect={
        <Button asChild variant="outline" size="sm">
          <Link to="/connections">Connect an agent</Link>
        </Button>
      }
    />
  );
}
