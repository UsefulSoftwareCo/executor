import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-account-page",
  kind: "invariant",
  tests: {
    "a-page-leaves-an-app-with-a-guarded-key": {
      title:
        "showing an app's accounts checks the stale ones again by itself, except when another program guards the key of one of them; a person can still have each one checked",
      invariant: "apps-host-account-page-leaves-guarded-apps",
    },
    "a-page-leaves-only-a-key-that-cannot-ask": {
      title:
        "an account whose key cannot be read and cannot ask is not checked by its app's page, while the app's other accounts are; a person can still have it checked",
      invariant: "apps-host-account-page-leaves-an-unreadable-key",
    },
    "a-page-says-why-a-guarded-key-was-not-read": {
      title:
        "an app's accounts page says why a key that another program guards could not be read last time, instead of showing that account's earlier check",
      invariant: "apps-host-account-page-shows-unread-keys",
    },
  },
} as const satisfies TestFile;
