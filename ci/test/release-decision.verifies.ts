import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-release-decision",
  kind: "invariant",
  tests: {
    "jobs-from-one-plan": {
      title:
        "each builder job is given the products its own plan would build, read from one plan of the release, and a job reaching past the release's products is refused",
      invariant: "release-jobs-from-one-plan",
    },
  },
} satisfies TestFile;
