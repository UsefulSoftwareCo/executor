import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-clock",
  kind: "invariant",
  tests: {
    "fires-at-deadline": {
      title: "a two-second budget fires exactly when the advances reach it, however they are split",
      invariant: "clock-fires-at-deadline",
    },
  },
} as const satisfies TestFile;
