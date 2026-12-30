import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-product-analytics",
  kind: "invariant",
  tests: {
    "records-completions-without-starts": {
      title: "local product analytics records tool completions and approvals without start events",
      invariant: "local-product-analytics-no-start-events",
    },
  },
} as const satisfies TestFile;
