import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-large-skill-catalog",
  kind: "invariant",
  tests: {
    "overlapping-reads-share-one-copy": {
      title:
        "overlapping reads of a skill catalog too large to retain each get their own skill from one stored copy, even when the reader that began loading it leaves, and never another app's",
      invariant: "large-skill-catalog-shared-while-read",
    },
  },
} as const satisfies TestFile;
