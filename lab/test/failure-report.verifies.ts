import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-failure-report",
  kind: "invariant",
  tests: {
    "an-error-that-does-not-return-is-reported": {
      title: "a test that fails and then passes on the same input still reports the error it had",
      invariant: "a-failed-property-reports-its-last-error",
    },
  },
} as const satisfies TestFile;
