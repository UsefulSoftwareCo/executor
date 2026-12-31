import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-shared-lists",
  kind: "invariant",
  tests: {
    "are-the-callers-own-and-current": {
      title:
        "list requests share a read only with the same caller's, never one that began before they asked, and another's leaving or failure does not reach them",
      invariant: "cloud-mcp-shared-lists-are-own-and-current",
    },
  },
} as const satisfies TestFile;
