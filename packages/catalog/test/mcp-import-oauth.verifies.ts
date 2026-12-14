import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "catalog-mcp-import-oauth",
  kind: "invariant",
  tests: {
    "uses-oauth-when-requested": {
      title: "MCP import wires a user account for requested OAuth even if discovery is public",
      invariant: "mcp-import-explicit-oauth",
    },
  },
} as const satisfies TestFile;
