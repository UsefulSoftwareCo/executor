import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-suspended-starts",
  kind: "invariant",
  tests: {
    "due-work-waits": {
      title:
        "an app's due work does not start while its owner is suspended or while nobody can say, not even after a deploy, and runs once the owner is not",
      invariant: "apps-host-starts-nothing-while-suspended",
    },
  },
} as const satisfies TestFile;
