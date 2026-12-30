import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-saved-copy",
  kind: "invariant",
  tests: {
    "a-copy-past-the-limit-is-never-loaded": {
      title:
        "a saved copy larger than the limit is not loaded, also when it replaced a small one while the source was being read, and the repository is read instead",
      invariant: "cloud-saved-copy-read-stays-within-its-limit",
    },
    "an-outdated-copy-is-forgotten": {
      title:
        "reading a saved copy that is behind the repository makes the next read go to the repository",
      invariant: "cloud-saved-copy-read-checks-the-repository",
    },
  },
} as const satisfies TestFile;
