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
    "slow-clients": {
      title:
        "a page whose client pauses is held packed, in a fraction of the room, and still arrives whole, and one whose client leaves gives its room back",
      invariant: "hosted-tool-pages-wait-packed",
    },
  },
} as const satisfies TestFile;
