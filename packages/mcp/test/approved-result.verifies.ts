import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-approved-result",
  kind: "invariant",
  tests: {
    "bounded-like-any-other": {
      title: "a result that arrives after an automatic approval is bounded like any other",
      invariant: "mcp-approved-results-fit-the-session",
    },
  },
} as const satisfies TestFile;
