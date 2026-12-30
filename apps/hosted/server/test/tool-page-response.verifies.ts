import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-tool-page-response",
  kind: "invariant",
  tests: {
    "same-answer": {
      title:
        "a page of tools is answered with the same bytes and content type, and its exact length, whatever its size",
      invariant: "hosted-tool-pages-answer-the-same-json",
    },
  },
} as const satisfies TestFile;
