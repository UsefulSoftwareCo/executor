import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-background-account-links",
  kind: "invariant",
  tests: {
    "links-carry-the-stored-provider": {
      title:
        "background work on a Local app is told the provider each linked account was connected to, and runs on the accounts of the provider the app requires now",
      invariant: "local-background-links-carry-the-stored-provider",
    },
    "links-leave-out-unusable-accounts": {
      title:
        "background work on a Local app is not given an account that was removed, belongs to another owner or was linked for someone else",
      invariant: "local-background-links-leave-out-unusable-accounts",
    },
  },
} as const satisfies TestFile;
