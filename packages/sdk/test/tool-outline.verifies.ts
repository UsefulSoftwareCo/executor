import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-tool-outline",
  kind: "invariant",
  tests: {
    "outline-matches-each-listing": {
      title:
        "an outline of several apps lists for each one the first tools its own listing shows under the same grant, with their arguments",
      invariant: "tool-outline-matches-each-listing",
    },
  },
} as const satisfies TestFile;
