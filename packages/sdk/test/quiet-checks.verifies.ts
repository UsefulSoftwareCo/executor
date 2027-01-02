import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-quiet-checks",
  kind: "invariant",
  tests: {
    "a-look-sees-what-a-pass-would-take": {
      title:
        "a host that sleeps between passes learns from a look whether a pass would set up a webhook source or end a subscription",
      invariant: "a-look-sees-what-a-pass-would-take",
    },
  },
} as const satisfies TestFile;
