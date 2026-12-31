import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-held-results",
  kind: "invariant",
  tests: {
    "follow-what-programs-keep": {
      title:
        "the estimate of what running programs hold follows what they keep, never falls for long texts, and ends with them",
      invariant: "mcp-held-results-are-estimated",
    },
  },
} as const satisfies TestFile;
