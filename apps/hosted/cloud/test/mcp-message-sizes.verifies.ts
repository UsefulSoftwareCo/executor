import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-message-sizes",
  kind: "invariant",
  tests: {
    "only-large-sizes": {
      title:
        "only the size of a large MCP message and a large number of open streams are recorded, and no content",
      invariant: "cloud-mcp-records-only-large-sizes",
    },
  },
} as const satisfies TestFile;
