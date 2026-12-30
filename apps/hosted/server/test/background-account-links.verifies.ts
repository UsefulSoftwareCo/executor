import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-background-account-links",
  kind: "invariant",
  tests: {
    "links-carry-the-stored-provider": {
      title:
        "background work on a hosted app is told the provider each linked account was connected to, and runs on the accounts of the provider the app requires now",
      invariant: "hosted-background-links-carry-the-stored-provider",
    },
    "links-leave-out-unusable-accounts": {
      title:
        "background work on a hosted app is not given an account that was removed, belongs to another organization or whose holder left, nor a member another member's account",
      invariant: "hosted-background-links-leave-out-unusable-accounts",
    },
  },
} as const satisfies TestFile;
