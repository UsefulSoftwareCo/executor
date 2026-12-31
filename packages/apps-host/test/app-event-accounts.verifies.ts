import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-app-event-accounts",
  kind: "invariant",
  tests: {
    "names-the-account-the-app-named": {
      title:
        "each event an app emits is recorded with the account it names, or with none when it names none, and one that names an account but no member, or by an id that is not Executor's, is refused alone",
      invariant: "apps-host-records-the-account-an-event-names",
    },
  },
} as const satisfies TestFile;
