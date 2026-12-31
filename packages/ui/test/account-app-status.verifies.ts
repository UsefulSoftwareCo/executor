import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-account-app-status",
  kind: "invariant",
  tests: {
    "sign-in-wins-over-checks": {
      title:
        "beside each app on Accounts, an account whose sign-in needs attention shows that sign-in state, never the app's earlier check",
      invariant: "account-app-status-prefers-sign-in",
    },
  },
} as const satisfies TestFile;
