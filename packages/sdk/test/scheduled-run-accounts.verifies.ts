import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-scheduled-run-accounts",
  kind: "invariant",
  tests: {
    "accounts-chosen-again-after-the-claim": {
      title:
        "a scheduled run chooses its accounts once before it is claimed and once after it is authorized, and runs on the second choice",
      invariant: "scheduled-run-uses-accounts-chosen-after-its-claim",
    },
  },
} as const satisfies TestFile;
