import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-relayed-events",
  kind: "invariant",
  tests: {
    "subscribes-with-the-client-s-accounts": {
      title:
        "an app lists, subscribes to and unsubscribes from another server's event with the accounts the client runs it with, as a call of that client, and the subscription keeps those accounts",
      invariant: "apps-host-relays-events-with-the-client-s-accounts",
    },
  },
} as const satisfies TestFile;
