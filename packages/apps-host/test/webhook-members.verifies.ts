import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-webhook-members",
  kind: "invariant",
  tests: {
    "each-member-gets-an-event-once": {
      title:
        "an event a provider sends to several members' webhooks with one id is handled once for each member, with an account of their own",
      invariant: "apps-webhook-event-once-per-member",
    },
  },
} as const satisfies TestFile;
