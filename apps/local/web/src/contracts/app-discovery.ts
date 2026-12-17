import type { AppId, VersionId } from "@executor-js/sdk";
import type { Atom } from "effect/reactivity";
import { toolsAtom } from "./api.ts";
import { appSkills } from "./app-browser.ts";
import { resources } from "./resources.ts";
import { refreshScheduleDiscovery } from "./schedules.ts";

export interface DiscoveryTarget {
  readonly app: AppId;
  readonly version: VersionId | null;
}

export const refreshAppDiscovery = (get: Atom.FnContext, target: DiscoveryTarget) => {
  get.refresh(toolsAtom({ app: target.app, version: target.version }));
  const version = target.version ?? undefined;
  const params = { app: target.app };
  appSkills.refresh(get, params, version);
  resources.refreshResourceDiscovery(get, params, version);
  refreshScheduleDiscovery(get, target.app);
};
