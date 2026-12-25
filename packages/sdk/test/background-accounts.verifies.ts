import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-background-accounts",
  kind: "invariant",
  tests: {
    "outdated-accounts-left-out": {
      title: "schedules and webhooks run on the linked accounts that fit the current provider",
      invariant: "background-runs-leave-out-outdated-accounts",
    },
    "each-requirement-its-own-accounts": {
      title:
        "two requirements of the same service each run on the account linked to them, never on the other's",
      invariant: "background-requirements-keep-their-own-accounts",
    },
    "app-and-version-in-one-read": {
      title:
        "choosing a background run's accounts reads the app and its active version with one statement, a version that is not active with one more, and the accounts with none",
      invariant: "background-accounts-read-the-app-once",
    },
    "says-what-is-missing": {
      title:
        "choosing a background run's accounts says whether the app, its deployment, the version it names or an account that version needs is missing",
      invariant: "background-accounts-say-what-is-missing",
    },
  },
} as const satisfies TestFile;
