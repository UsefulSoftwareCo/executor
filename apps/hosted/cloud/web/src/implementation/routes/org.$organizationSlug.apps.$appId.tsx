import { AccountConnectionDialog } from "@executor-js/hosted-web/pages/connection-dialog";
import {
  appsPlatformAtom,
  connectionReturnPath,
} from "@executor-js/hosted-web/contracts/apps-host";
import { useOrganizationRoute } from "@executor-js/hosted-web/organization";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { createFileRoute } from "@tanstack/react-router";
import { OpenAppAction } from "@executor-js/hosted-web/pages/app-sign-in";
import { AppDetailPage, appDetailPageReads } from "@executor-js/hosted-web/pages/app-detail";
import { parseAppSearch } from "@executor-js/hosted-web/contracts/navigation";
import { parseAppParams } from "@executor-js/hosted-web/route-params";

export const Route = createFileRoute("/org/$organizationSlug/apps/$appId")({
  params: { parse: parseAppParams },
  validateSearch: parseAppSearch,
  staticData: {
    organizationReads: (organization, params, search) => [
      ...appDetailPageReads(organization, params, search),
      appsPlatformAtom(organization),
    ],
  },
  component: AppPage,
});
function AppPage() {
  const { appId } = Route.useParams();
  const { view, tool, connection, client } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { organization } = useOrganizationRoute();
  const appsPlatform = useAtomValue(appsPlatformAtom(organization));
  return (
    <>
      <AppDetailPage
        appId={appId}
        view={view}
        tool={tool}
        openApp={(app) => <OpenAppAction app={app} />}
        appsHost={AsyncResult.isSuccess(appsPlatform) && appsPlatform.value}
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
