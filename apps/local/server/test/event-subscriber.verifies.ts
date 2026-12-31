import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-event-subscriber",
  kind: "invariant",
  tests: {
    "every-client-subscribes-for-the-operator": {
      title:
        "a subscription made with the server's API key or by a connected client is the operator's, kept under its own grant",
      invariant: "local-event-subscriptions-are-the-operators",
    },
  },
} as const satisfies TestFile;
