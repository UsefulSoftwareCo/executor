import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "journeys-recorded-order-check",
  kind: "invariant",
  tests: {
    "refuses-an-undeclared-random-order": {
      title:
        "features:check refuses a checkpoint recording two or more items the product orders at random unless the checkpoint declares them unordered",
      invariant: "recorded-order-check-refuses-undeclared-order",
    },
  },
} as const satisfies TestFile;
