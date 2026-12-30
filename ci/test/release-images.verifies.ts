import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-release-images",
  kind: "check",
  tests: {
    "tag-only-base-named": {
      title:
        "a base image the release builds from, named by tag alone, fails the step with its file and line",
      check: "release-images",
    },
    "digests-pass": {
      title: "release images all named by digest pass the step",
      check: "release-images",
    },
  },
} as const satisfies TestFile;
