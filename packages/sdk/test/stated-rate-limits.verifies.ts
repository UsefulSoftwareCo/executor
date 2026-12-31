import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-stated-rate-limits",
  kind: "invariant",
  tests: {
    "said-to-be-rate-limits": {
      title:
        "a 403 whose documented message is a rate limit is reported as one that can be retried, and every other refusal as before",
      invariant: "stated-rate-limits-are-reported-as-rate-limits",
    },
  },
} as const satisfies TestFile;
