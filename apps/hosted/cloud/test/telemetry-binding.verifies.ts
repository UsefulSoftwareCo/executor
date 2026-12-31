import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-telemetry-binding",
  kind: "invariant",
  tests: {
    "no-metrics-target": {
      title: "a deployed Cloud Worker is bound to a traces and a logs target and no metrics target",
      invariant: "cloud-telemetry-binding-has-no-metrics-target",
    },
  },
} as const satisfies TestFile;
