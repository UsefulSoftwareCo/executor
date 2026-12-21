import { createFileRoute } from "@tanstack/react-router";
import { AuthenticationGate } from "../app.tsx";
import { ManagedBrowser } from "@executor-js/ui/dashboard/managed-browser";
import { parseAppParams } from "../route-params.ts";

export const Route = createFileRoute("/apps/$appId/browser")({
  params: { parse: parseAppParams },
  component: BrowserRoute,
});
function BrowserRoute() {
  const { appId } = Route.useParams();
  return (
    <AuthenticationGate>
      <ManagedBrowser
        allowNativeWindow
        key={appId}
        endpoint={`/api/managed-browser/${encodeURIComponent(appId)}`}
      />
    </AuthenticationGate>
  );
}
