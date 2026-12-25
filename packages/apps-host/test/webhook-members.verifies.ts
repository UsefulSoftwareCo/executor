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
    "going-back-repeats-nothing": {
      title:
        "after an app goes back to a build from before members had their own claims, an event any member's handler ran for is not handled again",
      invariant: "apps-webhook-going-back-repeats-nothing",
    },
  },
} as const satisfies TestFile;
