import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-suspended-starts",
  kind: "invariant",
  tests: {
    "due-work-waits": {
      title:
        "an app's due work does not start while its owner is suspended or while nobody can say, not even after a deploy, and runs once the owner is not",
      invariant: "apps-host-starts-nothing-while-suspended",
    },
    "nothing-due-comes-before-the-next-question": {
      title:
        "while nobody can say whether an app may start its work, no work that is due brings the host's alarm forward",
      invariant: "apps-host-waits-to-ask-again",
    },
    "a-long-delivery-is-checked-now-and-then": {
      title: "a delivery that runs past its deadline is checked again after a while, not at once",
      invariant: "apps-host-checks-long-deliveries-now-and-then",
    },
  },
} as const satisfies TestFile;
