import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-handles",
  kind: "invariant",
  tests: {
    "counts-only-the-tests-handles": {
      title:
        "the after-each wait ignores a handle exactly when the runner opened it, not the test, the product or a dependency",
      invariant: "handle-wait-counts-only-the-tests-handles",
    },
  },
} as const satisfies TestFile;
