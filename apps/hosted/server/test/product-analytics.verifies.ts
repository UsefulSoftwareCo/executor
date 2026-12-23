import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-product-analytics",
  kind: "invariant",
  tests: {
    "records-completions-without-starts": {
      title: "hosted product analytics records completion events without start events",
      invariant: "hosted-product-analytics-no-start-events",
    },
  },
} as const satisfies TestFile;
