import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-failed-deploys",
  kind: "invariant",
  tests: {
    "a-kept-format-is-no-unchanged-app": {
      title:
        "when a failed deploy cannot give back the app format it reserved, the answer does not say that nothing changed, also when the build ran out of memory",
      invariant: "apps-host-kept-format-is-a-change",
    },
  },
} as const satisfies TestFile;
