import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-failure",
  kind: "invariant",
  tests: {
    "ignores-external-scripts": {
      title:
        "the app-failure bootstrap ignores third-party and non-asset script load errors and reports failing app asset scripts",
      invariant: "apps-failure-script-filter",
    },
  },
} as const satisfies TestFile;
