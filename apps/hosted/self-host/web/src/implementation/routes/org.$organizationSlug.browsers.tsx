import { createFileRoute } from "@tanstack/react-router";
import { BrowsersPage } from "@executor-js/hosted-web/pages/browsers";

export const Route = createFileRoute("/org/$organizationSlug/browsers")({
  component: SelfHostBrowsersPage,
});

function SelfHostBrowsersPage() {
  return (
    <BrowsersPage disabledMessage="The browser channel is disabled on this server (EXECUTOR_BROWSER_BRIDGE=false)." />
  );
}
