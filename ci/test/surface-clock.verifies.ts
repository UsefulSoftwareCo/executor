import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-surface-clock",
  kind: "invariant",
  tests: {
    "repeating-jobs-run-once-however-slow-the-host": {
      title:
        "a job a host repeats runs once while the surface snapshots are recorded, however long that takes, and a declared long poll is still answered",
      invariant: "surface-snapshots-do-not-depend-on-speed",
    },
  },
} as const satisfies TestFile;
