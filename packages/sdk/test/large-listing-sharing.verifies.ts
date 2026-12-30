import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-large-listing-sharing",
  kind: "invariant",
  tests: {
    "pages-share-one-copy": {
      title:
        "readers of a tool listing too large to retain share one copy while it is in memory, and only for the same account selection",
      invariant: "large-listing-shared-while-in-use",
    },
    "remembers-few-listings": {
      title: "a process remembers a fixed number of listings too large to retain",
      invariant: "large-listings-remembered-are-bounded",
    },
    "older-large-listing-keeps-newer": {
      title: "an older listing too large to retain never replaces a newer one that is kept",
      invariant: "large-listing-never-replaces-newer",
    },
  },
} as const satisfies TestFile;
