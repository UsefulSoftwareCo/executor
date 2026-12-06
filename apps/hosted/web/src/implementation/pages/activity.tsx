import { Link } from "@tanstack/react-router";
import type { ToolCallRange } from "@executor-js/sdk/tool-call-log";
import { Button } from "@executor-js/ui/components/button";
import { ActivityPage as SharedActivityPage } from "@executor-js/ui/dashboard/activity";
import {
  defaultToolCallRange,
  parseToolCallSearch,
  type ActivitySearchChange,
  type ToolCallPageRequest,
  type ToolCallSearch,
} from "@executor-js/ui/contracts/tool-calls";
import {
  toolCallFiltersAtom,
  ToolCallFiltersKey,
  toolCallPageAtom,
  toolCallPageKey,
} from "../../contracts/tool-calls.ts";
import { HostedFailure } from "../components/dashboard-bindings.tsx";
import { MemberAvatar } from "../components/member-avatar.tsx";
import { type OrganizationPageReads, useOrganizationRoute } from "../components/organization.tsx";

export const activityPageReads: OrganizationPageReads = (organization, _params, search = {}) => {
  const parsed = parseToolCallSearch(search);
  return [
    toolCallPageAtom(toolCallPageKey(organization, parsed)),
    toolCallFiltersAtom(
      new ToolCallFiltersKey({ organization, range: parsed.range ?? defaultToolCallRange }),
    ),
  ];
};

export function ActivityPage({
  search,
  onSearchChange,
}: {
  readonly search: ToolCallSearch;
  readonly onSearchChange: ActivitySearchChange;
}) {
  const { organization, slug, role } = useOrganizationRoute();
  return (
    <SharedActivityPage
      key={organization}
      search={search}
      onSearchChange={onSearchChange}
      page={(next: ToolCallSearch, request?: ToolCallPageRequest) =>
        toolCallPageAtom(toolCallPageKey(organization, next, request))
      }
      filters={(range: ToolCallRange) =>
        toolCallFiltersAtom(new ToolCallFiltersKey({ organization, range }))
      }
      Failure={HostedFailure}
      people={{
        kind: "organization",
        everyone: role === "owner" || role === "admin",
        MemberMark: MemberAvatar,
      }}
      connect={
        <Button asChild variant="outline" size="sm">
          <Link to="/org/$organizationSlug/connect" params={{ organizationSlug: slug }}>
            Connect an agent
          </Link>
        </Button>
      }
    />
  );
}
