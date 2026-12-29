import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-tool-call-look",
  kind: "invariant",
  tests: {
    "looks-on-within-limits": {
      title:
        "Activity keeps looking further back one answer at a time, loses no answer, rests when stopped, when it has found a page of matches or when its time is up, and goes on from where it rested",
      invariant: "activity-looks-on-within-limits",
    },
  },
} as const satisfies TestFile;
