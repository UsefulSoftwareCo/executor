import { revalidated } from "@executor-js/ui/contracts/refresh";
import { settles } from "@executor-js/ui/hooks/settle";
import { activeId, type App } from "@executor-js/sdk";
import {
  makeSkillAtoms,
  type SkillBindings,
  type WorkflowBindings,
} from "@executor-js/ui/contracts/app-browser";
import { resources, type ResourceTarget } from "./resources.ts";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import type { HostedError } from "./errors.ts";
import { HostedClient } from "./api.ts";
import { retainProtectedFailure } from "./protected-query.ts";

export const appSkills = makeSkillAtoms<ResourceTarget, HostedError>({
  skills: (request) => HostedClient.query("skills", "list", request).pipe(revalidated, settles),
  bundle: (request) => HostedClient.query("skills", "bundle", request).pipe(revalidated, settles),
  retainFailure: retainProtectedFailure,
});

export function appBrowserBindings(
  organization: OrganizationReference,
  app: App,
): SkillBindings<HostedError> & WorkflowBindings<HostedError> {
  const target = { organization, app: app.id };
  const version = activeId(app) ?? undefined;
  return {
    ...appSkills.bindings(target, version),
    ...resources.workflowBindings(target, version),
  };
}
