import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-shared-search-reads",
  kind: "invariant",
  tests: {
    "another-sdk-uses-the-batch": {
      title:
        "an SDK uses the search reads another SDK built from the same options made for many apps, and sends no statement of its own for any of them",
      invariant: "search-reads-shared-between-sdks",
    },
    "refuses-reads-made-for-something-else": {
      title:
        "a search read made ahead for another actor, version, account or owner, or already used, is ignored, and the app is read as if nothing had been read ahead",
      invariant: "search-reads-only-for-what-they-were-made",
    },
  },
} as const satisfies TestFile;
