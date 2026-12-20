import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-media-content",
  kind: "invariant",
  tests: {
    "copy-on-write-and-lifts-media": {
      title:
        "executionResultContent avoids cloning when no media exists and lifts/deduplicates media safely",
      invariant: "mcp-media-content-copy-on-write",
    },
  },
} as const satisfies TestFile;
