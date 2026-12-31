import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-app-erasure",
  kind: "invariant",
  tests: {
    "erases-only-what-is-listed-and-unused": {
      title:
        "erasing a deleted app's stored data leaves every other app's data alone, and keeps the app's own when anything about it differs from the list",
      invariant: "erasure-takes-only-listed-unused-apps",
    },
    "held-data-comes-back": {
      title: "data that was held instead of erased is all there again once it is restored",
      invariant: "held-app-data-can-be-restored",
    },
  },
} as const satisfies TestFile;
