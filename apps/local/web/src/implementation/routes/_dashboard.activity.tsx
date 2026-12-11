import { createFileRoute } from "@tanstack/react-router";
import { parseToolCallSearch } from "@executor-js/ui/contracts/tool-calls";
import { ActivityPage } from "../pages/activity.tsx";

export const Route = createFileRoute("/_dashboard/activity")({
  staticData: { section: "activity" },
  validateSearch: parseToolCallSearch,
  component: Page,
});

function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ActivityPage
      search={search}
      onSearchChange={(next, options) => {
        void navigate({
          search: (current) => ({ ...current, ...next }),
          replace: options?.replace ?? false,
          resetScroll: false,
        });
      }}
    />
  );
}
