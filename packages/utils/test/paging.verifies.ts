import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "utils-paging",
  kind: "invariant",
  tests: {
    "repeated-cursor-stops": {
      title: "a listing stops at its first repeated cursor and an honest one is never cut short",
      invariant: "repeated-cursor-stops-a-listing",
    },
  },
} as const satisfies TestFile;
