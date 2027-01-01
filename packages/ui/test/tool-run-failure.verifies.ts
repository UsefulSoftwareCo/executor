import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-tool-run-failure",
  kind: "invariant",
  tests: {
    "keeps-change-warning": {
      title:
        "a failed run warns that it may have made changes, unless the tool only reads or the call never reached the app",
      invariant: "failed-run-keeps-change-warning",
    },
  },
} as const satisfies TestFile;
