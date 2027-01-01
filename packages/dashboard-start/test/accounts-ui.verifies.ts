import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-accounts",
  kind: "invariant",
  tests: {
    "one-password-account-says-where-to-reconnect": {
      title:
        "on the Accounts page, an account that used 1Password says to reconnect it on the app's Accounts tab and enter the key",
      invariant: "one-password-account-says-where-to-reconnect",
    },
  },
} as const satisfies TestFile;
