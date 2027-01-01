import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-older-client-answers",
  kind: "invariant",
  tests: {
    "links-in-data-stay-in-place": {
      title:
        "data shaped like a resource link reaches a client on MCP 2025-03-26 whole and in place, through call, execute and a router, and later revisions get it as a resource_link block",
      invariant: "mcp-older-clients-read-links-in-place",
    },
    "links-from-apps-arrive-as-text": {
      title:
        "a resource link in an app's own tool content or prompt reaches a client on MCP 2025-03-26 as text with every field, and later revisions as a resource_link block",
      invariant: "mcp-older-clients-read-app-links-as-text",
    },
  },
} as const satisfies TestFile;
