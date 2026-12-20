import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-batch-execution",
  kind: "invariant",
  tests: {
    "resources-belong-to-one-request": {
      title:
        "Concurrent Cloud dashboard batches each build and release one SQL pool and executor while individual reads keep their own scopes",
      invariant: "cloud-dashboard-batch-resources",
    },
  },
} as const satisfies TestFile;
