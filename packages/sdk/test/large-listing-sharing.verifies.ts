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
    "a-read-apart-shares-no-failure": {
      title:
        "while a read that may use less than others is still evaluating a listing, another read evaluates its own instead of getting the first one's failure",
      invariant: "listings-read-apart-share-no-failure",
    },
    "a-read-apart-leaves-no-failure": {
      title:
        "after a listing failed for a read that may use less than others, the next read evaluates its own instead of getting that remembered failure",
      invariant: "listings-read-apart-leave-no-failure",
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
