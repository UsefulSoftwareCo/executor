import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-workflow-app-refusal",
  kind: "invariant",
  tests: {
    "a-run-ends-at-once-without-the-app": {
      title:
        "a workflow run of a person who may no longer use the app ends at once, when it opens and at its next step, with and without accounts, and isn't tried again as if storage had failed",
      invariant: "workflow-run-ends-without-the-app",
    },
  },
} as const satisfies TestFile;
