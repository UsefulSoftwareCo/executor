import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-document-transfer",
  kind: "invariant",
  tests: {
    "dashboard-render-ends-cleanly": {
      title:
        "the Api receives the whole document, status and headers even when it reads slowly, and workerd records a successful Dashboard render",
      invariant: "cloud-dashboard-render-ends-cleanly",
    },
  },
} as const satisfies TestFile;
