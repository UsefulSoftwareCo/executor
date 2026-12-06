import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { WebhookSetupPage as SharedPage } from "@executor-js/ui/dashboard/webhook-setup";
import type { AppId, WebhookId } from "@executor-js/sdk";
import { hostedWebhookSetupAtoms } from "../../contracts/webhook-setup.ts";
import { HostedFailure } from "../components/dashboard-bindings.tsx";
import { useOrganizationRoute } from "../components/organization.tsx";
import { useSettled } from "@executor-js/ui/hooks/settle";
export function WebhookSetupPage({
  appId,
  subscriptionId,
}: {
  readonly appId: AppId;
  readonly subscriptionId: WebhookId;
}) {
  const { organization } = useOrganizationRoute();
  const atoms = hostedWebhookSetupAtoms(organization, appId, subscriptionId);
  const complete = useSettled(useAtomSet(atoms.complete, { mode: "promiseExit" }));
  const remove = useSettled(useAtomSet(atoms.remove, { mode: "promiseExit" }));
  const confirmRemoval = useSettled(useAtomSet(atoms.confirmRemoval, { mode: "promiseExit" }));
  return (
    <SharedPage
      result={useAtomValue(atoms.details)}
      complete={complete}
      remove={() => remove()}
      confirmRemoval={() => confirmRemoval()}
      retry={useAtomRefresh(atoms.details)}
      Failure={HostedFailure}
    />
  );
}
