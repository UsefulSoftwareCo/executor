import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-workflow-run-outage",
  kind: "invariant",
  tests: {
    "outlives-a-short-outage": {
      title:
        "a workflow run goes on when its accounts cannot be read for a moment, whatever the cause, and ends at once when its sign-in has ended, an account is missing or its use is refused, also through the app's own process",
      invariant: "workflow-run-outlives-a-short-outage",
    },
  },
} as const satisfies TestFile;
