import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "published-directory",
  kind: "invariant",
  tests: {
    "one-finished-directory-for-concurrent-builders": {
      title:
        "builders that start at once publish one finished directory and the rest reuse it; a directory left unfinished is never read or replaced, and nothing built aside is left behind",
      invariant: "published-directory-one-finished-for-concurrent-builders",
    },
  },
} as const satisfies TestFile;
