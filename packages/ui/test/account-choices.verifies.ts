import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-account-choices",
  kind: "invariant",
  tests: {
    "outdated-links-can-be-unlinked": {
      title: "the Accounts tab lists an account linked for an earlier provider definition",
      invariant: "accounts-tab-shows-outdated-links",
    },
  },
} as const satisfies TestFile;
