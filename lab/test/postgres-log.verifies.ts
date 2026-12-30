import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-postgres-log",
  kind: "invariant",
  tests: {
    "beside-the-product-log": {
      title:
        "the lab's Postgres writes its log, with the time of every connection it receives, beside the log of the product it serves, so a run's evidence keeps both",
      invariant: "postgres-log-beside-the-product-log",
    },
  },
} as const satisfies TestFile;
