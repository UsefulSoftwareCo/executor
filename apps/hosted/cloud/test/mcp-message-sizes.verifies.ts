import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-message-sizes",
  kind: "invariant",
  tests: {
    "only-large-sizes": {
      title: "only the size of a large MCP message is recorded, and nothing it contains",
      invariant: "cloud-mcp-records-only-large-sizes",
    },
  },
} as const satisfies TestFile;
