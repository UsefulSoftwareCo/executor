import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-tool-search",
  kind: "surface",
  surfaces: ["mcp", "local-api"],
  tests: {
    "ranks-by-tool-and-app-words": {
      title:
        "search finds tools by words of their own and by their app's name, ranks the closer match first, and finds nothing for words no tool has",
      verifies: [
        "mcp search",
        "tools.find-and-call/search-by-words",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;
