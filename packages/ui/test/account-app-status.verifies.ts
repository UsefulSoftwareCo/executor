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
    "an-unread-key-wins-over-checks": {
      title:
        "an account whose key could not be read shows that and never an earlier check, and showing an account kept elsewhere starts no check",
      invariant: "account-app-status-names-an-unread-key",
    },
    "an-unread-key-wins-over-unavailable": {
      title:
        "an account whose key could not be read says so also when its sign-in state cannot be read either, and still says first when it needs to sign in again",
      invariant: "account-app-status-explains-an-unavailable-account",
    },
    "a-key-that-was-not-looked-up-is-not-checked": {
      title:
        "an account whose key's place could not be looked up shows that and never an earlier check, and showing it starts no check",
      invariant: "account-app-status-leaves-an-unknown-key",
    },
  },
} as const satisfies TestFile;
