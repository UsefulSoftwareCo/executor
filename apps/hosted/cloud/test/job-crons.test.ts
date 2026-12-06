import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { cronsOf, jobCrons, jobRunners } from "../src/contracts/job-crons.ts";
import declarations from "./job-crons.verifies.ts";

type Job = keyof typeof jobCrons;
const jobs = Object.keys(jobCrons) as [Job, ...Array<Job>];

const wholeDatabase: ReadonlyArray<Job> = [
  "organization-removal",
  "provisioning",
  "data-steps",
  "site-assets",
  "welcome-emails",
  "workflow-reconcile",
  "app-domain-heartbeat",
  "tool-call-log",
  "billing-reconcile",
  "agent-grant-expiry",
];

const schedules = (worker: "front" | "twin", job: Job) =>
  cronsOf(worker).flatMap(({ cron, jobs }) => jobs.filter((each) => each === job).map(() => cron));

tests(declarations, {
  "each-job-runs-once-per-cron": property(
    { job: Schema.Literals(jobs) },
    ({ job }) =>
      Effect.sync(() => {
        const front = schedules("front", job);
        const twin = schedules("twin", job);
        expect([job, front]).toEqual([job, [jobCrons[job]]]);
        expect([job, twin]).toEqual([job, jobRunners[job] === "each" ? [jobCrons[job]] : []]);
        if (wholeDatabase.includes(job))
          expect([job, front.length + twin.length]).toEqual([job, 1]);
        for (const worker of ["front", "twin"] as const) {
          const crons = cronsOf(worker).map(({ cron }) => cron);
          expect(new Set(crons).size).toBe(crons.length);
        }
      }),
    { runs: 40 },
  ),
});
