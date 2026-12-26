import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-relist-line",
  kind: "invariant",
  tests: {
    "the-last-of-many-starts-in-time": {
      title:
        "with tool calls that never pause and listings that never end, the last of 57 waiting apps starts listing its tools within 117 seconds, and the last of 200 within 403",
      invariant: "apps-host-relists-start-in-time",
    },
    "whatever-happens-the-line-moves-on": {
      title:
        "whatever searches, calls, cancelled calls, hung or failing listings and clock changes come in whatever order, each waiting app starts in its turn, as early as the rules allow and never later",
      invariant: "apps-host-relist-line-keeps-its-rules",
    },
  },
} as const satisfies TestFile;
