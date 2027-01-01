import { Cron, Result } from "effect";
import type { AppDescription } from "../../../apps-next/src/contract.ts";

export interface DeployWarning {
  readonly code:
    | "WakesOverLimit"
    | "PageNotBuilt"
    | "PageBuildWarning"
    | "PreviewNotBuilt"
    | "AppsVersionDiffers"
    | "ResponseNotRun"
    | "PageFilesNotPublic"
    | "UnknownMigrations"
    | "HostPortNotListed"
    | "PrivateAddressRefused"
    | "SkillLeftOut"
    | "PartUnavailable"
    | "ConnectReserved";
  readonly message: string;
}

const HOUR_MS = 60 * 60_000;

const slotsInAnHour = (expression: string, timeZone: string | null, from: number) => {
  const parsed = Cron.parse(expression, timeZone ?? undefined);
  if (Result.isFailure(parsed)) return [];
  const slots: Array<number> = [];
  for (const at of Cron.sequence(parsed.success, new Date(from))) {
    const time = at.getTime();
    if (time >= from + HOUR_MS) break;
    slots.push(time);
  }
  return slots;
};

export const scheduledJobWarnings = (
  description: Pick<AppDescription, "scheduledJobs">,
  limits: { readonly wakesPerHour: number; readonly wakeSpacingMs: number },
  now: number,
): ReadonlyArray<DeployWarning> => {
  const jobs = description.scheduledJobs === "unknown" ? [] : description.scheduledJobs;
  const warnings: Array<DeployWarning> = [];
  const wakes = new Set(jobs.flatMap((job) => slotsInAnHour(job.cron, job.timeZone, now)));
  if (wakes.size > limits.wakesPerHour)
    warnings.push({
      code: "WakesOverLimit",
      message: `The app's scheduled jobs (${jobs.map((job) => job.name).join(", ")}) ask for ${wakes.size} wakes an hour by themselves, and Executor wakes an app at most ${limits.wakesPerHour} times an hour. Past that, the rest of the hour's wakes are spaced to one every ${limits.wakeSpacingMs / 1000} s: a run that is due waits for the next wake and runs then, late rather than dropped, so the jobs run less often than their schedules say. Each refused wake is recorded in the app's calls as a wake with outcome refused.`,
    });
  return warnings;
};
