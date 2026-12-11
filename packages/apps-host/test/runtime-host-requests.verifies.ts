import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-runtime-host-requests",
  kind: "invariant",
  tests: {
    "telemetry-waits-for-answers": {
      title:
        "telemetry goes to the host in the app's own export only once a buffer is half full or has dropped, and otherwise waits whole for the invocation's report",
      invariant: "apps-runtime-telemetry-waits-for-answers",
    },
  },
} as const satisfies TestFile;
