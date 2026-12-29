import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-live-answers",
  kind: "invariant",
  tests: {
    "one-answer-waits-for-a-slow-viewer": {
      title:
        "a viewer that stops reading leaves at most one finished answer waiting however often the data changes, and gets the newest once it reads again",
      invariant: "live-answers-wait-for-the-viewer",
    },
  },
} as const satisfies TestFile;
