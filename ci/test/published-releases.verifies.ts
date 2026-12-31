import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-published-releases",
  kind: "invariant",
  tests: {
    "found-however-many-are-newer": {
      title:
        "the publisher finds a release by its tag however many newer releases GitHub lists before it, and finds none for a tag that has no release",
      invariant: "release-lookup-reads-every-page",
    },
  },
} as const satisfies TestFile;
