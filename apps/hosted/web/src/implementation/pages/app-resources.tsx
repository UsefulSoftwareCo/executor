import {
  AppResources as SharedPage,
  type AppResourcesProps,
} from "@executor-js/ui/dashboard/app-resources";
import { resources, savedDeliveries } from "../../contracts/resources.ts";
import { HostedFailure } from "../components/dashboard-bindings.tsx";
import { useOrganizationRoute } from "../components/organization.tsx";

export function AppResources({
  app,
  view,
  canManage,
}: AppResourcesProps & { readonly canManage?: boolean }) {
  const { organization, slug } = useOrganizationRoute();
  const target = { organization, app: app.id };
  return (
    <SharedPage
      app={app}
      view={view}
      resources={resources}
      target={target}
      canManage={canManage}
      setupHref={(id) => `/org/${encodeURIComponent(slug)}/webhooks/${app.id}/${id}`}
      savedDeliveries={view === "webhooks" ? savedDeliveries(target) : undefined}
      Failure={HostedFailure}
    />
  );
}
