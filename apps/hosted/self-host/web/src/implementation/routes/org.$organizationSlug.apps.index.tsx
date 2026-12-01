import { createFileRoute } from "@tanstack/react-router";
import { AppsPage, appsPageReads } from "@executor-js/hosted-web/pages/apps";

export const Route = createFileRoute("/org/$organizationSlug/apps/")({
  component: SelfHostAppsPage,
  staticData: { organizationReads: appsPageReads },
});

function SelfHostAppsPage() {
  return <AppsPage appsHost />;
}
