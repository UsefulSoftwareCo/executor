import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-workflow-run-outage",
  kind: "invariant",
  tests: {
    "outlives-a-short-outage": {
      title:
        "a workflow run whose accounts cannot be read for a moment goes on, and one that lost its account fails at once",
      invariant: "workflow-run-outlives-a-short-outage",
    },
  },
} as const satisfies TestFile;
