import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-call-input-memory",
  kind: "invariant",
  tests: {
    "one-copy-while-running": {
      title:
        "a tool call with an eight-million-character input delivers all of it, and keeps one copy in memory while the tool runs",
      invariant: "mcp-call-keeps-one-input-copy",
    },
  },
} as const satisfies TestFile;
