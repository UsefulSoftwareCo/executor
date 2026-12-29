import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-call-record-restart",
  kind: "invariant",
  tests: {
    "restart-reads-only-open-calls": {
      title:
        "after a restart over 10,000 finished calls, the three sweeps together read under 50 rows",
      invariant: "apps-host-restart-reads-open-calls",
    },
    "restart-closes-each-kind-of-open-call": {
      title:
        "a running call, a deploy row and a waiting approval left open by a restart close with their outcome, error and duration: as cut off when the next call arrives, and as unknown or expired once their time is up",
      invariant: "apps-host-restart-closes-each-open-call",
    },
    "open-calls-store-no-start": {
      title:
        "a call written as running or as waiting for approval with a start is stored without one and closed by the next sweep, and a finished call keeps its start",
      invariant: "apps-host-open-calls-store-no-start",
    },
    "sweeps-match-a-full-read": {
      title:
        "over generated histories of calls, approvals, deploys and restarts, the sweeps leave every column of every row as statements that read the whole log do, also when the two take turns on one app",
      invariant: "apps-host-sweeps-match-full-read",
    },
  },
} as const satisfies TestFile;
