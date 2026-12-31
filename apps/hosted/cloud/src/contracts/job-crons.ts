import { Schema } from "effect";
import type { BackgroundJob } from "../infrastructure/background-jobs.ts";

export const jobCrons = {
  "organization-removal": "* * * * *",
  provisioning: "* * * * *",
  "data-steps": "* * * * *",
  "catalog-updates": "* * * * *",
  "repository-recovery": "* * * * *",
  "schedule-wake": "* * * * *",
  "site-assets": "* * * * *",
  "welcome-emails": "*/5 * * * *",
  "workflow-reconcile": "*/5 * * * *",
  "app-domain-heartbeat": "*/5 * * * *",
  "tool-call-log": "*/5 * * * *",
  "removed-apps": "*/5 * * * *",
  "organization-removal-restart": "17 4 * * *",
  "billing-reconcile": "17 4 * * *",
  "agent-grant-expiry": "17 4 * * *",
} as const satisfies Record<BackgroundJob, string>;

export const jobRunners = {
  "organization-removal": "front",
  provisioning: "front",
  "data-steps": "each",
  "catalog-updates": "front",
  "repository-recovery": "each",
  "schedule-wake": "each",
  "site-assets": "front",
  "welcome-emails": "front",
  "workflow-reconcile": "front",
  "app-domain-heartbeat": "front",
  "tool-call-log": "front",
  "removed-apps": "front",
  "organization-removal-restart": "front",
  "billing-reconcile": "front",
  "agent-grant-expiry": "front",
} as const satisfies Record<BackgroundJob, "front" | "each">;

export const apiWorkerIds = { front: "Api", twin: "ApiApps" } as const;
export const ApiWorkerId = Schema.Literals([apiWorkerIds.front, apiWorkerIds.twin]);

export const cronsOf = (worker: typeof ApiWorkerId.Type) => {
  const crons = new Map<string, Array<BackgroundJob>>();
  for (const [job, cron] of Object.entries(jobCrons) as Array<[BackgroundJob, string]>) {
    if (worker === apiWorkerIds.twin && jobRunners[job] !== "each") continue;
    crons.set(cron, [...(crons.get(cron) ?? []), job]);
  }
  return [...crons].map(([cron, jobs]) => ({ cron, jobs }));
};
