import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-served-apps",
  kind: "invariant",
  tests: {
    "a-limited-grant-reads-only-its-apps": {
      title:
        "an agent whose grant names one app is shown that app alone, and the app host is asked about no other",
      invariant: "local-mcp-lists-read-only-granted-apps",
    },
  },
} as const satisfies TestFile;
