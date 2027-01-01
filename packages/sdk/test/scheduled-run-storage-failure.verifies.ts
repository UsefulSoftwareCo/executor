import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-scheduled-run-storage-failure",
  kind: "invariant",
  tests: {
    "stays-on": {
      title:
        "a schedule whose run fails on a storage error stays on and runs at its next time, and one its app no longer defines is turned off",
      invariant: "storage-failure-never-turns-a-schedule-off",
    },
  },
} as const satisfies TestFile;
