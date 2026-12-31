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
    "the-first-answers-tell-the-size": {
      title:
        "of many calls of a tool not used before, four run first and the others follow once one of them has answered, or after a bounded time",
      invariant: "mcp-new-tools-show-their-size-first",
    },
  },
} as const satisfies TestFile;
