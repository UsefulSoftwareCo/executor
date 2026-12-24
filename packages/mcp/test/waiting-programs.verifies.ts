import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-waiting-programs",
  kind: "invariant",
  tests: {
    "pay-only-for-apps-they-use": {
      title:
        "50 programs that use one of 138 apps each hold little while they wait, see every app and read that app's tools once",
      invariant: "mcp-programs-pay-for-the-apps-they-use",
    },
  },
} as const satisfies TestFile;
