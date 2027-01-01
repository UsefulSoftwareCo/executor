import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-saved-deliveries",
  kind: "invariant",
  tests: {
    "says-what-to-do": {
      title:
        "a webhook's saved deliveries show only what happened, and each problem says what to do",
      invariant: "saved-deliveries-say-what-to-do",
    },
  },
} as const satisfies TestFile;
