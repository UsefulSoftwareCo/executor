import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-tool-listing-page",
  kind: "invariant",
  tests: {
    "one-target-lists-as-ranked": {
      title: "listing one app's tools without words returns the same page as the ranked search",
      invariant: "one-target-tool-listing-matches-ranked-search",
    },
  },
} as const satisfies TestFile;
