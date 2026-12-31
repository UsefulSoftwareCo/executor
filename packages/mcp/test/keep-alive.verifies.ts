import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-keep-alive",
  kind: "invariant",
  tests: {
    "only-between-messages": {
      title:
        "an open event stream gets a keep-alive about every five seconds, only between whole messages, and stops when its reader leaves",
      invariant: "mcp-keep-alives-never-split-a-message",
    },
  },
} as const satisfies TestFile;
