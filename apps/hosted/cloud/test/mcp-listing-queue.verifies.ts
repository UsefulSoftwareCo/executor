import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-listing-queue",
  kind: "invariant",
  tests: {
    "waits-its-turn": {
      title:
        "list requests past the limit wait and are answered in order, whatever happens to the ones before them, and one that waits too long is told to retry",
      invariant: "cloud-mcp-listing-waits-its-turn",
    },
  },
} as const satisfies TestFile;
