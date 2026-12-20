import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-public-export-check",
  kind: "check",
  tests: {
    "refused-line-named": {
      title: "a tracked line holding a home directory fails the step, named with its file and line",
      check: "public-export",
    },
    "excepted-file-passes": {
      title: "the rule's own test, which holds invented examples, does not fail the step",
      check: "public-export",
    },
  },
} as const satisfies TestFile;
