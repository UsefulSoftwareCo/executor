import { revalidated } from "@executor-js/ui/contracts/refresh";
import { settles } from "@executor-js/ui/hooks/settle";
import { activeId, type App } from "@executor-js/sdk";
import {
  makeSkillAtoms,
  type SkillBindings,
  type WorkflowBindings,
} from "@executor-js/ui/contracts/app-browser";
import { resources, type ResourceTarget } from "./resources.ts";
import { Cause, Match, Option } from "effect";
import type { DashboardError } from "./errors.ts";
import { DashboardClient } from "./api.ts";

const denied = Match.type<DashboardError>().pipe(
  Match.tags({
    DashboardUnauthorized: () => true,
    DashboardForbidden: () => true,
    AppNotFound: () => true,
    AppSkillNotFound: () => true,
    VersionNotFound: () => true,
  }),
  Match.orElse(() => false),
);

export const appSkills = makeSkillAtoms<ResourceTarget, DashboardError>({
  skills: (request) =>
    DashboardClient.query("appBrowser", "skills", request).pipe(revalidated, settles),
  bundle: (request) =>
    DashboardClient.query("appBrowser", "skillBundle", request).pipe(revalidated, settles),
  retainFailure: (cause) => {
    const error = Cause.findErrorOption(cause);
    return Option.isNone(error) || !denied(error.value);
  },
});

export function appBrowserBindings(
  app: App,
): SkillBindings<DashboardError> & WorkflowBindings<DashboardError> {
  const target = { app: app.id };
  const version = activeId(app) ?? undefined;
  return {
    ...appSkills.bindings(target, version),
    ...resources.workflowBindings(target, version),
  };
}
