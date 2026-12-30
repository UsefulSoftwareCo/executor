import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-truncated-text",
  kind: "invariant",
  tests: {
    "long-description-stays-valid-unicode": {
      title:
        "a direct tool whose description is cut to the 2,000-character limit, wherever the cut lands among emoji and other astral characters, is listed with valid Unicode text ending in …",
      invariant: "mcp-truncated-text-valid-unicode",
    },
  },
} as const satisfies TestFile;
