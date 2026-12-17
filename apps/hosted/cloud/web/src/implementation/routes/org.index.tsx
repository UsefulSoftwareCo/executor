import { createFileRoute } from "@tanstack/react-router";
import { HostedEntryLoading } from "@executor-js/hosted-web/entry";
import { OrganizationsPage } from "@executor-js/hosted-web/pages/organizations";

export const Route = createFileRoute("/org/")({
  component: OrganizationsPage,
  pendingComponent: HostedEntryLoading,
});
