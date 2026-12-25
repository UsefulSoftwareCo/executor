import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-call-record-sweep",
  kind: "invariant",
  tests: {
    "second-sweep-reads-only-new-calls": {
      title:
        "with 10,000 finished calls kept, a second sweep reads none of them again, and a sweep after one more call has passed the cutoff reads that call only",
      invariant: "apps-host-call-sweep-reads-new-calls",
    },
    "open-calls-close-on-time": {
      title:
        "an unanswered call and an approval nobody answered, each passed over by an earlier sweep, close once their time is up: at a records read, and at the app host's alarm with no read",
      invariant: "apps-host-open-calls-close-on-time",
    },
    "open-calls-close-after-restart": {
      title:
        "a call and an approval left open when workerd restarts are closed by a sweep after the restart",
      invariant: "apps-host-open-calls-close-after-restart",
    },
    "late-open-calls-close": {
      title:
        "an approval noted after sweeps have passed its start time, and a call a sweep closed that is written again as running, are closed by the next sweep",
      invariant: "apps-host-late-open-calls-close",
    },
    "failed-sweep-is-repeated": {
      title:
        "a sweep whose write fails closes nothing, and the next sweep closes the call and the approval it was to close",
      invariant: "apps-host-failed-sweep-repeated",
    },
  },
} as const satisfies TestFile;
