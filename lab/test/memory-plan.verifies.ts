import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "memory-plan",
  kind: "invariant",
  tests: {
    "plans-a-unit-once": {
      title:
        "runs side by side are planned once, together, and each run then checks its own need against the share it was given, not the machine's free memory",
      invariant: "journey-unit-plans-memory-once",
    },
    "plans-cloud-at-its-whole-suite-peak": {
      title:
        "Cloud is planned at its whole group's peak over a whole suite, 11,000 MB: Cloud's growth follows work done, not minutes, so the run that does the most work without swapping sets it, here a whole suite at 2 workers on a 32 GB machine that never swapped (seed 694394193), whose runtimes, dev server and Postgres reached 10,858 MB at minute 27; a 16 GB run read low because pages swapped out are not resident. A whole suite on a 16 GB machine is refused with the machine size that fits",
      invariant: "journey-plan-counts-cloud-at-its-whole-suite-peak",
    },
    "refuses-what-does-not-fit": {
      title:
        "a journey run that would not fit in the machine's memory is refused before it starts, with the numbers and the largest worker count that fits",
      invariant: "journey-run-fits-in-memory",
    },
  },
} as const satisfies TestFile;
