import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-scheduled-run-retries",
  kind: "invariant",
  tests: {
    "unstarted-occurrence": {
      title:
        "an occurrence whose runner stopped before its tool was called runs again once, and one whose tool was called never does",
      invariant: "scheduled-occurrence-retried-only-before-start",
    },
  },
} as const satisfies TestFile;
