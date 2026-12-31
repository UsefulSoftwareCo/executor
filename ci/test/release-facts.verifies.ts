import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-release-facts",
  kind: "invariant",
  tests: {
    "failed-check-fails-its-job": {
      title: "a platform's job fails when one of its checks failed, or when none ran",
      invariant: "release-failed-check-fails-its-job",
    },
    "newest-beta-known-without-its-record": {
      title:
        "a stable release from an older beta is refused when a newer beta is public without a record, whether the release tags, npm or both name it, and also when the stable version is a fix below that beta",
      invariant: "release-newest-beta-known-without-its-record",
    },
  },
} as const satisfies TestFile;
