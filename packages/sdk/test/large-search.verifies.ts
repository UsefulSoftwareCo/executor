import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-large-search",
  kind: "invariant",
  tests: {
    "large-results-come-in-pages": {
      title:
        "a search whose tools, routers or shared definitions are very large reads a bounded part of them, and its pages together hold every tool once, in order, each with its router and definitions",
      invariant: "tool-search-reads-are-bounded",
    },
    "checking-a-listing-leaves-out-its-routers": {
      title:
        "checking whether an app's kept tool list is current reads only its routers that failed",
      invariant: "tool-search-checks-skip-working-routers",
    },
  },
} as const satisfies TestFile;
