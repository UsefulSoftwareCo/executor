import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-clock",
  kind: "invariant",
  tests: {
    "fires-at-deadline": {
      title: "a two-second budget fires exactly when the advances reach it, however they are split",
      invariant: "clock-fires-at-deadline",
    },
    "answered-work-may-finish": {
      title:
        "closing the host waits for work that an answered request left running, and reports nothing once it has finished",
      invariant: "clock-lets-answered-work-finish",
    },
    "forgotten-waits-are-reported": {
      title:
        "closing the host reports a request that still waits on the clock at once, and work left by an answered request when it never finishes",
      invariant: "clock-reports-waits-nobody-ends",
    },
  },
} as const satisfies TestFile;
