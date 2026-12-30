import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-search-index-writes",
  kind: "invariant",
  tests: {
    "same-tools-take-one-statement": {
      title:
        "writing a tool list whose tools did not change sends one statement, also when it retires an older list or brings back a retired one",
      invariant: "search-index-renews-in-one-statement",
    },
    "writes-keep-the-newest-list": {
      title:
        "after any order of writes each list holds its newest tools, older lists of the same accounts are retired, and lists retired past the retention are gone with their tools",
      invariant: "search-index-keeps-the-newest-list",
    },
  },
} as const satisfies TestFile;
