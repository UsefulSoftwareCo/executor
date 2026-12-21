import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-retired-test-addresses",
  kind: "invariant",
  tests: {
    "answered-before-any-lookup": {
      title:
        "an app address under a deleted test stage is answered 404 without running the handler, while every other address, including a live test stage's own, reaches it",
      invariant: "cloud-retired-test-addresses-skip-the-database",
    },
  },
} as const satisfies TestFile;
