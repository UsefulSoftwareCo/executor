import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-event-recipients",
  kind: "invariant",
  tests: {
    "events-reach-clients-by-account": {
      title:
        "an app's event reaches the clients that may run the app with the accounts it names, or as itself when it names none",
      invariant: "local-events-follow-the-accounts-a-client-runs-with",
    },
  },
} as const satisfies TestFile;
