import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-scheduled-run-leases",
  kind: "invariant",
  tests: {
    "run-kept-while-leased": {
      title:
        "a run in its own process goes on while the coordinator is replaced, and ends only when its lease runs out",
      invariant: "scheduled-run-outlives-its-coordinator",
    },
  },
} as const satisfies TestFile;
