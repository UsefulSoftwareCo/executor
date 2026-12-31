import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-data-versions",
  kind: "invariant",
  tests: {
    "never-wrong-about-a-release": {
      title:
        "whether a release can open the data is answered rightly or not at all, whichever releases have used it",
      invariant: "local-never-wrong-about-which-release-opens-its-data",
    },
  },
} as const satisfies TestFile;
