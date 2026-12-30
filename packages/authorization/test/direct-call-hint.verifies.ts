import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "authorization-direct-call-hint",
  kind: "invariant",
  tests: {
    "hints-only-listed-tool-apps": {
      title: "a grant hints a direct call only to an app its tool catalog lists",
      invariant: "direct-call-hint-within-tool-catalog",
    },
  },
} as const satisfies TestFile;
