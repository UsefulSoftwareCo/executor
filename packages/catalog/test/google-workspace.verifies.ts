import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "catalog-google-workspace",
  kind: "invariant",
  tests: {
    "asks-for-sign-in": {
      title:
        "Google Workspace MCP servers list tools without credentials and are still added with Google sign-in",
      invariant: "google-workspace-mcp-needs-sign-in",
    },
  },
} as const satisfies TestFile;
