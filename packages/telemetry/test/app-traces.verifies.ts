import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "telemetry-app-traces",
  kind: "invariant",
  tests: {
    "http-client-spans-named-by-method": {
      title:
        "a request an app sends through the invocation's fetch is traced as http.client <METHOD>, a name app telemetry keeps, whatever its method and answer",
      invariant: "app-telemetry-http-client-spans-named-by-method",
    },
    "batch-carries-every-parent": {
      title:
        "app traces retain remote parents and omit descendants of unfinished or oversized local spans",
      invariant: "app-telemetry-batch-carries-every-parent",
    },
  },
} as const satisfies TestFile;
