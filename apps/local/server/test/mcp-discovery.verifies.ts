import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-mcp-discovery",
  kind: "surface",
  surfaces: ["mcp", "local-api"],
  tests: {
    "describes-json-text-inputs": {
      title: "describe shows the JSON shape encoded by the account health tools' string parameters",
      verifies: ["mcp describe", "tools.find-and-call/describe"],
    },
    "odd-schemas-affect-no-other-app": {
      title:
        "search, describe and a program's search answer for every app when one app's API description sets schema keywords to null, and still show the rest of its types",
      verifies: ["mcp search", "mcp describe", "tools.find-and-call/search-by-words"],
    },
    "shows-router-descriptions": {
      title:
        "search and describe show the first line of each router description once, even without a title or instructions",
      verifies: [
        "mcp search",
        "mcp describe",
        "tools.find-and-call/search-by-words",
        "tools.find-and-call/describe",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;
