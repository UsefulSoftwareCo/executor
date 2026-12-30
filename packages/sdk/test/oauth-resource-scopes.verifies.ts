import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-resource-scopes",
  kind: "invariant",
  tests: {
    "highlevel-mcp": {
      title: "HighLevel MCP sign-in omits rejected metadata scopes and respects explicit requests",
      invariant: "highlevel-mcp-advertised-scopes",
    },
  },
} as const satisfies TestFile;
