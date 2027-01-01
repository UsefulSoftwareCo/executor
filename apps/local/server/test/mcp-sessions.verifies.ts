import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-mcp-sessions",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "forgets-least-recently-used": {
      title:
        "forgets the least recently used session once more than 256 are open, and its client can initialize again",
      verifies: ["http local * /mcp"],
    },
    "keeps-recently-used": {
      title: "keeps the 256 most recently used sessions, counting a request as use",
      verifies: ["http local * /mcp"],
    },
  },
} as const satisfies TestFile;
