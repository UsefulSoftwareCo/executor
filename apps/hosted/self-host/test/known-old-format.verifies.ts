import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-known-old-format",
  kind: "invariant",
  tests: {
    "an-account-limited-call-asks-nothing": {
      title:
        "a call to an app with a version, whose grant names an account, does not ask whether the app is a new-format one",
      invariant: "account-limited-calls-trust-the-version-they-read",
    },
    "a-change-between-calls-is-found": {
      title:
        "an app that becomes a new-format one between two calls of a program is still called, under a grant that names an account",
      invariant: "calls-find-an-app-that-changed-format",
    },
    "a-change-during-a-call-is-found": {
      title:
        "an app that becomes a new-format one after a call read its version is asked about again and called",
      invariant: "calls-recheck-the-format-when-a-version-is-gone",
    },
    "a-new-format-app-gets-its-accounts": {
      title:
        "a new-format app is called with exactly the accounts its grant names, even when the call could not read the app's version first",
      invariant: "new-format-calls-carry-the-grants-accounts",
    },
  },
} as const satisfies TestFile;
