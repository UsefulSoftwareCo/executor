import { activeId } from "@executor-js/sdk";
import type { App, AppId, VersionId } from "@executor-js/sdk";
import type { Atom } from "effect/reactivity";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import { toolsAtom } from "./tools.ts";
import { appSkills } from "./app-browser.ts";
import { resources } from "./resources.ts";
import { refreshScheduleDiscovery } from "./schedules.ts";

export interface DiscoveryTarget {
  readonly organization: OrganizationReference;
  readonly app: AppId;
  readonly version: VersionId | null;
}

export const discoveryTarget = (
  organization: OrganizationReference,
  app: App,
): DiscoveryTarget => ({
  organization,
  app: app.id,
  version: activeId(app),
});

export const refreshAppDiscovery = (get: Atom.FnContext, target: DiscoveryTarget) => {
  const version = target.version ?? undefined;
  get.refresh(toolsAtom({ organization: target.organization, app: target.app, version }));
  const params = { organization: target.organization, app: target.app };
  appSkills.refresh(get, params, version);
  resources.refreshResourceDiscovery(get, params, version);
  refreshScheduleDiscovery(get, target);
};
