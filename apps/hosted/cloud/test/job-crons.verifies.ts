import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-job-crons",
  kind: "invariant",
  tests: {
    "shared-runtime-dispatches-by-worker": {
      title:
        "The shared Apps v2 runtime dispatches all jobs on the front API and only per-Worker jobs on its twin at each scheduled tick",
      invariant: "cloud-crons-dispatch-by-worker",
    },
    "each-job-runs-once-per-cron": {
      title:
        "Api schedules every background job with either API runtime on its one cron, and the Apps V2 twin schedules only the jobs whose work is its own, so no job that works on the whole database outside the data step journal's leases runs twice",
      invariant: "cloud-background-jobs-run-once",
    },
  },
} as const satisfies TestFile;
