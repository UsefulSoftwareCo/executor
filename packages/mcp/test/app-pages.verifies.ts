import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-app-pages",
  kind: "invariant",
  tests: {
    "a-missing-page-says-why": {
      title:
        "reading an app's page says whether the page is not there or the app could not provide it, and Executor's own failure is reported",
      invariant: "mcp-app-pages-say-why-they-are-missing",
    },
  },
} as const satisfies TestFile;
