import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-typecheck-scripts",
  kind: "check",
  tests: {
    "each-script-once": {
      title: "the typecheck reports each broken CI and release script exactly once",
      check: "typecheck",
    },
  },
} as const satisfies TestFile;
