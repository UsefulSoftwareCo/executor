import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "journeys-generated-check",
  kind: "invariant",
  tests: {
    "refuses-a-stale-or-missing-output": {
      title:
        "features:check accepts generated listings that match what bun run features writes, and names one that differs by any byte as stale and one that is absent as missing",
      invariant: "generated-check-refuses-stale-outputs",
    },
  },
} as const satisfies TestFile;
