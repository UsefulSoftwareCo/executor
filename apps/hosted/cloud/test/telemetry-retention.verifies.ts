import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-telemetry-retention",
  kind: "invariant",
  tests: {
    "details-expire": {
      title:
        "a production deploy limits the traces and the logs to 180 days and keeps the security log for 400",
      invariant: "cloud-telemetry-details-expire",
    },
  },
} as const satisfies TestFile;
