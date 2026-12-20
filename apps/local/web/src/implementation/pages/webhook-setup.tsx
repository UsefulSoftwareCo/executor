import { WebhookSetupPage as SharedPage } from "@executor-js/ui/dashboard/webhook-setup";
import type { AppId, WebhookId } from "@executor-js/sdk";
import { localWebhookSetupAtoms } from "../../contracts/webhook-setup.ts";
import { Failure } from "../components/common.tsx";

export function WebhookSetupPage({
  appId,
  subscriptionId,
}: {
  readonly appId: AppId;
  readonly subscriptionId: WebhookId;
}) {
  const atoms = localWebhookSetupAtoms(appId, subscriptionId);
  return <SharedPage atoms={atoms} Failure={Failure} />;
}
