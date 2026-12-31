import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-remote-budget",
  kind: "invariant",
  tests: {
    "stops-at-the-minimum": {
      title:
        "no machine is rented or kept unless the last reading of the paid time is above the minimum",
      invariant: "remote-rents-only-above-the-minimum",
    },
    "one-failed-reading-stops-no-run": {
      title:
        "a run goes on through failed readings until fifteen minutes after the last good one, and none starts on a failed one",
      invariant: "remote-stops-when-the-balance-stays-unread",
    },
    "only-repeatable-suites-run-here": {
      title: "a command written for a rented machine never starts on this one by itself",
      invariant: "remote-runs-only-its-own-suites-here",
    },
  },
} as const satisfies TestFile;
