import { activeId, type App, type AppId, type WebhookId } from "@executor-js/sdk";
import type { ComponentType } from "react";
import type { FailureProps } from "../../contracts/dashboard.ts";
import type { makeResourceAtoms } from "../../contracts/resources.ts";
import { useDashboard } from "./context.tsx";
import { Button } from "../components/button.tsx";
import { AppWorkflows } from "./app-workflows.tsx";
import { AppWebhooks, WebhookSourceConfigurations, type DeliveryQuery } from "./webhooks.tsx";
import { WorkflowStart, WorkflowTerminate } from "./workflow-actions.tsx";

export interface AppResourcesProps {
  readonly app: App;
  readonly view: "workflows" | "webhooks";
}

export function AppResources<R, E, T extends { readonly app: AppId }>({
  app,
  view,
  resources,
  target,
  setupHref,
  canManage = true,
  savedDeliveries,
  Failure,
}: AppResourcesProps & {
  readonly resources: ReturnType<typeof makeResourceAtoms<R, E, T>>;
  readonly target: T;
  readonly setupHref: (id: WebhookId) => string;
  readonly canManage?: boolean | undefined;
  readonly savedDeliveries?: DeliveryQuery | undefined;
  readonly Failure: ComponentType<FailureProps<NoInfer<E>>>;
}) {
  const { AppLink } = useDashboard();
  if (view === "workflows") {
    const version = activeId(app);
    const bindings = resources.workflowBindings(target, version ?? undefined);
    return (
      <AppWorkflows
        key={String(version)}
        app={app}
        bindings={bindings}
        start={(definition, onStarted) => (
          <WorkflowStart
            key={definition.name}
            definition={definition}
            start={bindings.start(definition.name)}
            editable
            onStarted={onStarted}
            Failure={Failure}
          />
        )}
        runAction={(run, workflow, cursor) => (
          <WorkflowTerminate
            run={run}
            terminate={bindings.terminate(run.id, workflow, cursor)}
            editable
            Failure={Failure}
          />
        )}
        Failure={Failure}
      />
    );
  }
  const hooks = resources.webhookBindings(target);
  return (
    <AppWebhooks
      query={hooks.query}
      sources={hooks.sources}
      accountsLink={
        Object.values(app.requirements.accounts).some(
          ({ scope }) => canManage || scope !== "app",
        ) && (
          <Button asChild variant="outline">
            <AppLink app={app.id} view="accounts">
              View accounts
            </AppLink>
          </Button>
        )
      }
      retry={hooks.retry}
      savedDeliveries={savedDeliveries}
      Failure={Failure}
      setupLink={(hook) => (
        <Button size="sm" variant="outline" asChild>
          <a href={setupHref(hook.id)}>
            {hook.status === "disabled" ? "Finish removal" : "Complete setup"}
          </a>
        </Button>
      )}
    >
      <WebhookSourceConfigurations
        query={hooks.sources}
        configure={hooks.configure}
        Failure={Failure}
      />
    </AppWebhooks>
  );
}
