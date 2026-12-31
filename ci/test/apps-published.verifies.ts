import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-apps-published",
  kind: "invariant",
  tests: {
    "only-the-publish-job": {
      title:
        "apps publication checks the workflow before reading the staged package, leaving rehearsals and comparisons alone",
      invariant: "apps-publish-from-actions",
    },
  },
} as const satisfies TestFile;
