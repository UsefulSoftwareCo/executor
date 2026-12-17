import { createFileRoute } from "@tanstack/react-router";
import { parseOrganizationSearch } from "@executor-js/hosted-web/contracts/navigation";
import { OrganizationPage } from "@executor-js/hosted-web/pages/organization";

export const Route = createFileRoute("/org/$organizationSlug/settings")({
  validateSearch: parseOrganizationSearch,
  component: SelfHostOrganizationPage,
});

function SelfHostOrganizationPage() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <OrganizationPage
      tab={tab}
      onTabChange={(next) => void navigate({ search: { tab: next }, replace: true })}
    />
  );
}
