import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-webhook-sweep",
  kind: "invariant",
  tests: {
    "outlives-a-failed-pass": {
      title:
        "the webhook sweep runs its next pass after one that fails or dies, and stops when its scope closes",
      invariant: "webhook-sweep-outlives-a-failed-pass",
    },
  },
} as const satisfies TestFile;
