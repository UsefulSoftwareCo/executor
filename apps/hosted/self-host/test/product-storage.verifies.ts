import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-product-storage",
  kind: "invariant",
  tests: {
    "transactions-reach-storage-whole": {
      title: "a transaction reaches storage once, at its end, and every commit survives a crash",
      invariant: "self-host-transactions-reach-storage-whole",
    },
  },
} as const satisfies TestFile;
