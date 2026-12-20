import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-unsettled",
  kind: "invariant",
  tests: {
    "shows-late-fields-unsettled": {
      title:
        "a field an MCP call marks as set later is shown as <unsettled> wherever it is in the result, and nothing else changes",
      invariant: "mcp-transcript-shows-late-fields-unsettled",
    },
  },
} as const satisfies TestFile;
