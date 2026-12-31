import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-search-words",
  kind: "invariant",
  tests: {
    "names-split-into-words": {
      title: "A name joined from words, abbreviations and digits is searched by each of them",
      invariant: "tool-search-splits-names-into-words",
    },
  },
} as const satisfies TestFile;
