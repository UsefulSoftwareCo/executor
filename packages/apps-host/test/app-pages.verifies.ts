import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-app-pages",
  kind: "invariant",
  tests: {
    "each-answer-is-measured": {
      title:
        "the trace holds the kind and the size of each answer the app host reads from an app, also of one that breaks off or takes too long, and nothing else from it",
      invariant: "apps-host-app-answers-are-measured",
    },
    "each-failure-has-its-name": {
      title:
        "the app host reads an app's page from a plain or a streamed answer and names each way the app can fail to give it",
      invariant: "apps-host-app-pages-name-their-failure",
    },
  },
} as const satisfies TestFile;
