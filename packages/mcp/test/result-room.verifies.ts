import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-result-room",
  kind: "invariant",
  tests: {
    "refuses-only-what-cannot-fit": {
      title:
        "a tool result is refused only when it is over the bound or cannot fit beside the results still held, and the answer gives its size",
      invariant: "mcp-tool-results-fit-the-session",
    },
  },
} as const satisfies TestFile;
