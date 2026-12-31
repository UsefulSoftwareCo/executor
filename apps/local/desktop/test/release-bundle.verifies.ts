import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "desktop-release-bundle",
  kind: "invariant",
  tests: {
    "no-test-switches": {
      title:
        "a release build bundles no test switch, so setting one in a shipped app's environment changes nothing",
      invariant: "desktop-release-has-no-test-switches",
    },
  },
} as const satisfies TestFile;
