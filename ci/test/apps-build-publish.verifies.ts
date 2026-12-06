import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-apps-build-publish",
  kind: "invariant",
  tests: {
    "a-reader-always-finds-a-complete-build": {
      title:
        "publishing a build into dist never leaves a file there missing or half-written: after every step each file is the old build's or the new one's, the end is exactly the new build, and files whose bytes did not change are not touched",
      invariant: "apps-build-publishes-without-a-half-written-dist",
    },
  },
} as const satisfies TestFile;
