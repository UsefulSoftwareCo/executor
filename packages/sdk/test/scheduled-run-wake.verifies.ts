import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-scheduled-run-wake",
  kind: "invariant",
  tests: {
    "ready-run-wakes-now": {
      title: "a ready run wakes the scheduler now, whatever its expiry",
      invariant: "ready-run-wakes-the-scheduler-now",
    },
    "probes-read-the-index": {
      title: "a reused plan finds the next wake and the running runs without reading finished runs",
      invariant: "scheduler-probes-read-the-run-index",
    },
  },
} as const satisfies TestFile;
