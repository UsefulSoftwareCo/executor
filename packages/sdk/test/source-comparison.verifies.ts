import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-source-comparison",
  kind: "invariant",
  tests: {
    "reads-only-what-fits": {
      title:
        "comparing a deploy with what it replaces reads each source only when its size fits, whatever its built page takes, and answers none otherwise",
      invariant: "sdk-source-comparison-reads-within-limit",
    },
    "reads-nothing-it-does-not-need": {
      title:
        "a commit that replaces a saved version is judged without reading any source, and without room for the sources none is read and none is waited for",
      invariant: "sdk-source-comparison-never-waits-for-room",
    },
  },
} as const satisfies TestFile;
