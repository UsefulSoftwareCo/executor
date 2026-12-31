import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-publication-hold",
  kind: "invariant",
  tests: {
    "a-lost-lock-stops-the-next-step": {
      title:
        "a stable release whose lock is released between two steps stops before the next public one and names what already moved; a beta goes on as before",
      invariant: "release-stable-stops-without-its-lock",
    },
  },
} as const satisfies TestFile;
