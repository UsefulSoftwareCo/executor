import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { RuntimeContext, Stack } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Layer, Schema } from "effect";
import { Api, ApiApps } from "../src/infrastructure/api-worker.ts";
import { scheduleJobCrons } from "../src/infrastructure/background-jobs.ts";
import {
  apiWorkerIds,
  cronsOf,
  jobCrons,
  jobRunners,
  type ApiWorkerId,
} from "../src/contracts/job-crons.ts";
import declarations from "./job-crons.verifies.ts";

type Job = keyof typeof jobCrons;
const jobs = Object.keys(jobCrons) as [Job, ...Array<Job>];

const wholeDatabase: ReadonlyArray<Job> = [
  "catalog-updates",
  "organization-removal",
  "organization-removal-restart",
  "provisioning",
  "site-assets",
  "welcome-emails",
  "workflow-reconcile",
  "app-domain-heartbeat",
  "tool-call-log",
  "removed-apps",
  "billing-reconcile",
  "agent-grant-expiry",
];

const schedules = (worker: typeof ApiWorkerId.Type, job: Job) =>
  cronsOf(worker).flatMap(({ cron, jobs }) => jobs.filter((each) => each === job).map(() => cron));

const dispatched = (worker: typeof Api | typeof ApiApps) =>
  Effect.gen(function* () {
    const ticks: Array<{ cron: string; jobs: Array<Job> }> = [];
    const jobs: Array<Job> = [];
    const runtime = scheduleJobCrons((job) =>
      Effect.sync(() => {
        jobs.push(job);
      }),
    ).pipe(
      Effect.provideService(Cloudflare.Workers.CronEventSource, (cron, run) =>
        Effect.gen(function* () {
          yield* run({ cron, scheduledTime: 0, noRetry: () => {} }).pipe(
            Effect.provide(RuntimeContext.phantom),
            Effect.orDie,
          );
          ticks.push({ cron, jobs: jobs.splice(0).sort() });
        }),
      ),
      Effect.as({ mcpBrowserGrant: () => Effect.die("unexpected grant request") }),
    );
    const layer: Layer.Layer<never, never, Cloudflare.Providers> = worker.make(
      { main: "virtual" },
      runtime,
    );
    yield* Layer.build(layer).pipe(
      Effect.provideService(Stack, {
        name: "test",
        stage: "test",
        resources: {},
        bindings: {},
        actions: {},
      }),
      Effect.provideService(Cloudflare.Providers, {
        kind: "ProviderCollection",
        providers: {},
        get: () => undefined,
      }),
      Effect.scoped,
    );
    return ticks.sort((a, b) => (a.cron < b.cron ? -1 : a.cron > b.cron ? 1 : 0));
  });

tests(declarations, {
  "shared-runtime-dispatches-by-worker": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* dispatched(Api)).toEqual([
          {
            cron: "* * * * *",
            jobs: [
              "catalog-updates",
              "data-steps",
              "organization-removal",
              "provisioning",
              "repository-recovery",
              "schedule-wake",
              "site-assets",
            ],
          },
          {
            cron: "*/5 * * * *",
            jobs: [
              "app-domain-heartbeat",
              "removed-apps",
              "tool-call-log",
              "welcome-emails",
              "workflow-reconcile",
            ],
          },
          {
            cron: "17 4 * * *",
            jobs: ["agent-grant-expiry", "billing-reconcile", "organization-removal-restart"],
          },
        ]);
        expect(yield* dispatched(ApiApps)).toEqual([
          { cron: "* * * * *", jobs: ["data-steps", "repository-recovery", "schedule-wake"] },
        ]);
      }),
    { runs: 1 },
  ),
  "each-job-runs-once-per-cron": property(
    { job: Schema.Literals(jobs) },
    ({ job }) =>
      Effect.sync(() => {
        const front = schedules(apiWorkerIds.front, job);
        const twin = schedules(apiWorkerIds.twin, job);
        expect([job, front]).toEqual([job, [jobCrons[job]]]);
        expect([job, twin]).toEqual([job, jobRunners[job] === "each" ? [jobCrons[job]] : []]);
        if (wholeDatabase.includes(job))
          expect([job, front.length + twin.length]).toEqual([job, 1]);
        for (const worker of Object.values(apiWorkerIds)) {
          const crons = cronsOf(worker).map(({ cron }) => cron);
          expect(new Set(crons).size).toBe(crons.length);
        }
      }),
    { runs: 40 },
  ),
});
