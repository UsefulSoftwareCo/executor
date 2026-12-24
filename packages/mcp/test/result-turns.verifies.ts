import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-result-turns",
  kind: "invariant",
  tests: {
    "large-results-wait-before-they-run": {
      title:
        "calls with large results wait their turn before they run, for a bounded time, and nothing else waits for them or is lost",
      invariant: "mcp-large-results-take-turns",
    },
  },
} as const satisfies TestFile;
