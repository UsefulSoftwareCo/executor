import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-tool-call-choices",
  kind: "invariant",
  tests: {
    "same-as-reading-every-call": {
      title:
        "Activity's filter choices are the ones reading every call in the range gives, named as in the latest call",
      invariant: "activity-filter-choices-match-the-calls",
    },
  },
} as const satisfies TestFile;
