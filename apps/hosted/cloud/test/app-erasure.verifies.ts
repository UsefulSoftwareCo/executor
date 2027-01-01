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
    "a-failed-run-keeps-its-place-for-a-while": {
      title:
        "after an erasing run fails, the next one is refused until the failed one has been quiet for 15 minutes, and then works",
      invariant: "failed-erasing-run-keeps-its-place",
    },
    "a-run-that-lost-its-place-moves-nothing-more": {
      title: "an erasing run whose place another run has taken moves no further file",
      invariant: "erasing-run-without-its-place-stops",
    },
  },
} as const satisfies TestFile;
