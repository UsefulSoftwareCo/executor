import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-shipped-framework",
  kind: "invariant",
  tests: {
    "the-release-holds-its-own-framework": {
      title: "a release holds the apps framework that its first start builds with",
      invariant: "release-ships-apps-framework",
    },
  },
} as const satisfies TestFile;
