import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-background-accounts",
  kind: "invariant",
  tests: {
    "outdated-accounts-left-out": {
      title: "schedules and webhooks run on the linked accounts that fit the current provider",
      invariant: "background-runs-leave-out-outdated-accounts",
    },
  },
} as const satisfies TestFile;
