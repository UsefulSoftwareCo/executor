import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-webhook-source-suspension",
  kind: "invariant",
  tests: {
    "left-alone-while-suspended": {
      title:
        "a suspended owner's webhook sources are neither set up nor in the way of other owners', and are set up after the suspension",
      invariant: "suspended-owner-sets-up-no-webhook",
    },
  },
} as const satisfies TestFile;
