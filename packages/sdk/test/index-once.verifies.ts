import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-index-once",
  kind: "invariant",
  tests: {
    "one-write-for-one-list": {
      title:
        "sessions that search the same new tool list at once share one write of its search index, and none answers before a write succeeded",
      invariant: "search-index-is-written-once",
    },
    "a-stopped-writer-is-replaced": {
      title:
        "when the session that writes a search index stops without a word, one waiting session takes over within seconds, and all of them find the list",
      invariant: "a-stopped-index-write-is-taken-over",
    },
  },
} as const satisfies TestFile;
