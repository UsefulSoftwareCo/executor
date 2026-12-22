import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "telemetry-idle-spans",
  kind: "invariant",
  tests: {
    "only-idle-spans-left-out": {
      title:
        "the isolate exports every span except listed internal ones that succeeded in no time and recorded nothing, and keeps the tree connected",
      invariant: "cloud-telemetry-idle-spans-left-out",
    },
  },
} as const satisfies TestFile;
