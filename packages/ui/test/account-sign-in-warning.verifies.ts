import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-account-sign-in-warning",
  kind: "invariant",
  tests: {
    "sign-in-state-wins-over-checks": {
      title:
        "the accounts list warns about an account that needs sign-in or is unavailable, whatever its last health check said",
      invariant: "accounts-list-sign-in-state-over-health",
    },
  },
} as const satisfies TestFile;
