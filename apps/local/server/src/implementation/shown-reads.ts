import { annotateSkillRead } from "@executor-js/app-templates/executor";
import type { Executor } from "@executor-js/sdk/core";
import { Effect } from "effect";

export const withShownReads = (seen: Executor, shown: Executor): Executor => ({
  ...seen,
  tools: {
    ...seen.tools,
    list: shown.tools.list,
    index: shown.tools.index,
    get: shown.tools.get,
  },
  skills: {
    ...shown.skills,
    read: (input) => shown.skills.read(input).pipe(Effect.tap(annotateSkillRead)),
  },
  schedules: { ...seen.schedules, definitions: shown.schedules.definitions },
  webhooks: { ...seen.webhooks, definitions: shown.webhooks.definitions },
  apps: {
    ...seen.apps,
    version: shown.apps.version,
    workflows: { ...seen.apps.workflows, list: shown.apps.workflows.list },
  },
});
