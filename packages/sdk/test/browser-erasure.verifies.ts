import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-browser-erasure",
  kind: "invariant",
  tests: {
    commit: {
      title:
        "profile cleanup commits with account deletion and an organization sweep supersedes it while offline",
      invariant: "browser-erasure-commits-with-removal",
    },
  },
} as const satisfies TestFile;
