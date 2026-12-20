import {
  AppResources as SharedPage,
  type AppResourcesProps,
} from "@executor-js/ui/dashboard/app-resources";
import { resources } from "../../contracts/resources.ts";
import { HostedFailure } from "../components/dashboard-bindings.tsx";
import { useOrganizationRoute } from "../components/organization.tsx";

export function AppResources({ app, view }: AppResourcesProps) {
  const { organization, slug } = useOrganizationRoute();
  return (
    <SharedPage
      app={app}
      view={view}
      resources={resources}
      target={{ organization, app: app.id }}
      setupHref={(id) => `/org/${encodeURIComponent(slug)}/webhooks/${app.id}/${id}`}
      Failure={HostedFailure}
    />
  );
}
