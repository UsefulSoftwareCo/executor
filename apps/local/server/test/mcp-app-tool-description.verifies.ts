import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-mcp-app-tool-description",
  kind: "surface",
  surfaces: ["mcp", "local-api"],
  tests: {
    "shows-root-description": {
      title:
        "with one tool per app, the tool lists the first line of the app description before its operations, cut the same way as search",
      verifies: [
        "tools.find-and-call/per-app-tool-description",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
    "keeps-description-without-app-text": {
      title:
        "with one tool per app, an app that has no description keeps the operations-only tool text",
      verifies: [
        "tools.find-and-call/per-app-tool-description",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;
