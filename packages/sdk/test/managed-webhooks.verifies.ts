import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-managed-webhooks",
  kind: "invariant",
  tests: {
    "live-source-subscriptions": {
      title:
        "reconciling a webhook source reads only that source's own subscriptions that are not stopped",
      invariant: "webhook-source-reads-only-live-subscriptions",
    },
  },
} as const satisfies TestFile;
