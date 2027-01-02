import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-page-shown",
  kind: "invariant",
  tests: {
    "a-hidden-tab-gives-its-connections-back": {
      title:
        "a hidden tab of the Local dashboard holds no connection, and is live again when shown, whatever failed meanwhile",
      invariant: "local-hidden-tab-gives-its-connections-back",
    },
  },
} as const satisfies TestFile;
