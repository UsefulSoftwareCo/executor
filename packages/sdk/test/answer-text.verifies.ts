import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-answer-text",
  kind: "invariant",
  tests: {
    "answers-travel-in-the-smaller-form": {
      title:
        "a tool answer with a few characters outside Latin-1 travels at one byte per character, one made mostly of them is not made larger, and both arrive unchanged",
      invariant: "tool-answers-travel-in-the-smaller-form",
    },
  },
} as const satisfies TestFile;
