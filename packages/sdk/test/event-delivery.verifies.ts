import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-event-delivery",
  kind: "invariant",
  tests: {
    "outlives-a-failed-pass": {
      title:
        "event delivery runs its next pass after one that fails or dies, and stops when it is interrupted",
      invariant: "event-delivery-outlives-a-failed-pass",
    },
  },
} as const satisfies TestFile;
