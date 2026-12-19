import { createFileRoute } from "@tanstack/react-router";
import { parseAppParams } from "@executor-js/hosted-web/route-params";
import { ManagedBrowser } from "@executor-js/ui/dashboard/managed-browser";

export const Route = createFileRoute("/org/$organizationSlug_/apps/$appId/browser")({
  params: {
    parse: (params) => ({ ...parseAppParams(params), organizationSlug: params.organizationSlug }),
  },
  component: BrowserRoute,
});
function BrowserRoute() {
  const { appId, organizationSlug } = Route.useParams();
  const endpoint = `/api/organizations/${encodeURIComponent(organizationSlug)}/apps/${encodeURIComponent(appId)}/browser`;
  return <ManagedBrowser key={endpoint} endpoint={endpoint} />;
}
