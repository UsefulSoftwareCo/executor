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
    "chosen-account-is-kept": {
      title:
        "after a provider changes, a connection chosen for one account never runs with another, and says when its own no longer fits",
      verifies: ["http local POST /dashboard/api/mcp/connections"],
    },
  },
} as const satisfies TestFile;
