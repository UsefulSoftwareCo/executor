import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-scheduled-run-suspension",
  kind: "invariant",
  tests: {
    "nothing-runs-while-suspended": {
      title:
        "a suspended owner's due schedule runs and records nothing, stays enabled, and runs again after the suspension",
      invariant: "suspended-owner-starts-no-run",
    },
  },
} as const satisfies TestFile;
