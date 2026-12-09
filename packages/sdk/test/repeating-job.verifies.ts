import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-repeating-job",
  kind: "invariant",
  tests: {
    "outlives-a-failed-pass": {
      title:
        "a repeating job runs its next pass after one that fails, dies or is interrupted on its own, and stops when it is interrupted",
      invariant: "repeating-job-outlives-a-failed-pass",
    },
  },
} as const satisfies TestFile;
