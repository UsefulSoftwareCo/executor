import { AccountConnectionDialog } from "@executor-js/hosted-web/pages/connection-dialog";
import { connectionReturnPath } from "@executor-js/hosted-web/contracts/apps-host";
import { createFileRoute } from "@tanstack/react-router";
import { OpenAppAction } from "@executor-js/hosted-web/pages/app-sign-in";
import { AppDetailPage, appDetailPageReads } from "@executor-js/hosted-web/pages/app-detail";
import { parseAppSearch } from "@executor-js/hosted-web/contracts/navigation";
import { parseAppParams } from "@executor-js/hosted-web/route-params";

export const Route = createFileRoute("/org/$organizationSlug/apps/$appId")({
  params: { parse: parseAppParams },
  validateSearch: parseAppSearch,
  staticData: { organizationReads: appDetailPageReads },
  component: AppPage,
});
function AppPage() {
  const { appId } = Route.useParams();
  const { view, tool, connection, client } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <>
      <AppDetailPage
        appId={appId}
        view={view}
        tool={tool}
        openApp={(app) => <OpenAppAction app={app} />}
        appsHost={import.meta.env.VITE_EXECUTOR_APPS_PLATFORM === "true"}
      />
      <AccountConnectionDialog
        connectionId={connection}
        client={client}
        returnPath={connectionReturnPath}
        onClose={() => {
          void navigate({ search: { view, tool }, replace: true });
        }}
      />
    </>
  );
}
