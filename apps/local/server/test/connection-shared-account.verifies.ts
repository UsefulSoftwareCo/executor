import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-connection-shared-account",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "personal-accounts-are-optional": {
      title:
        "a connection can run an app without a personal account when the app only accepts them, and not when it needs one",
      verifies: [
        "http local POST /dashboard/api/mcp/connections",
        "http local PUT /dashboard/api/mcp/connections/:connection",
      ],
    },
  },
} as const satisfies TestFile;
