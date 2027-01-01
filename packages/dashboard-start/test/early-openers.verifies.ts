import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-early-openers",
  kind: "invariant",
  tests: {
    "held-buttons-only-open": {
      title:
        "every dashboard button whose early press is kept is the trigger of a menu, a panel, a dialog or a tab and does nothing else when pressed, apart from recording its use",
      invariant: "early-presses-are-kept-only-for-openers",
    },
  },
} as const satisfies TestFile;
