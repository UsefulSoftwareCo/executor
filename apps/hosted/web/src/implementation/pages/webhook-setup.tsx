import { WebhookSetupPage as SharedPage } from "@executor-js/ui/dashboard/webhook-setup";
import type { AppId, WebhookId } from "@executor-js/sdk";
import { hostedWebhookSetupAtoms } from "../../contracts/webhook-setup.ts";
import { HostedFailure } from "../components/dashboard-bindings.tsx";
import { useOrganizationRoute } from "../components/organization.tsx";

export function WebhookSetupPage({
  appId,
  subscriptionId,
}: {
  readonly appId: AppId;
  readonly subscriptionId: WebhookId;
}) {
  const { organization } = useOrganizationRoute();
  const atoms = hostedWebhookSetupAtoms(organization, appId, subscriptionId);
  return <SharedPage atoms={atoms} Failure={HostedFailure} />;
}
