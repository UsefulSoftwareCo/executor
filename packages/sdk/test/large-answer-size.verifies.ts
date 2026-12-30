import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-large-answer-size",
  kind: "invariant",
  tests: {
    "large-answers-are-measured-before-they-leave": {
      title:
        "the runner records the size of an answer of a million characters or more in the call's trace, before the caller receives it, and nothing for a smaller one",
      invariant: "large-answer-size-recorded-by-sender",
    },
  },
} as const satisfies TestFile;
