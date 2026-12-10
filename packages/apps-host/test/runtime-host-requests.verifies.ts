import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-runtime-host-requests",
  kind: "invariant",
  tests: {
    "only-work-writes-report": {
      title:
        "only writes to the cluster's messages and replies count as background work, and sharding's own bookkeeping counts as nothing",
      invariant: "apps-runtime-reports-only-work-writes",
    },
    "host-wakes-by-next-work": {
      title:
        "the host calls into the app by its next wake whichever answers it keeps, and a wake at or after one it was told is not sent again",
      invariant: "apps-runtime-host-wakes-by-next-work",
    },
    "telemetry-waits-for-answers": {
      title:
        "telemetry goes to the host in the app's own export only once a buffer is half full or has dropped, and otherwise waits whole for an answer",
      invariant: "apps-runtime-telemetry-waits-for-answers",
    },
  },
} as const satisfies TestFile;
