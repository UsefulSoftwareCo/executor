import { createFileRoute } from "@tanstack/react-router";
import { BrowsersPage } from "@executor-js/hosted-web/pages/browsers";

export const Route = createFileRoute("/org/$organizationSlug/browsers")({
  component: CloudBrowsersPage,
});

function CloudBrowsersPage() {
  return <BrowsersPage />;
}
