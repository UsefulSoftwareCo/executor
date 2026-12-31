import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-invocation-trace",
  kind: "invariant",
  tests: {
    "console-names-the-trace": {
      title:
        "the summary of a Worker invocation takes its request's trace and span from what the Worker wrote to its console, whether or not the caller sampled the trace",
      invariant: "cloud-invocation-summary-names-its-trace",
    },
  },
} as const satisfies TestFile;
