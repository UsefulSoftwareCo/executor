import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-failure",
  kind: "invariant",
  tests: {
    "ignores-external-scripts": {
      title: "only a failed app script opens the load failure dialog and sends a trace",
      invariant: "apps-failure-script-filter",
    },
  },
} as const satisfies TestFile;
