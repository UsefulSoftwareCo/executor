import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-background-refreshes",
  kind: "invariant",
  tests: {
    "a-call-waits-only-for-its-own-refreshes": {
      title:
        "a call ends while another call's catalog refresh still runs, and the other call waits for its refresh, which is stored",
      invariant: "apps-call-waits-only-for-its-own-refreshes",
    },
    "every-refresh-that-ends-is-settled": {
      title:
        "a call ends once each refresh it started has succeeded, failed or been interrupted, and not before",
      invariant: "apps-call-settles-every-refresh",
    },
    "listings-at-once-refresh-once": {
      title:
        "of five listings that find the same old catalog at once, one refreshes it and the others answer from the stored copy and end",
      invariant: "apps-one-refresh-of-a-catalog-at-a-time",
    },
    "a-refresh-runs-apart-from-transactions": {
      title:
        "a listing inside a transaction of the app refreshes its catalog once, not before that transaction has ended, and the refresh is stored whether it commits or rolls back",
      invariant: "apps-refresh-apart-from-transactions",
    },
    "a-refresh-is-noted-before-it-runs": {
      title:
        "a refresh that outlasts its call is stopped, and the next listing answers from the stored copy without starting another; another catalog is still refreshed",
      invariant: "apps-refresh-noted-before-it-runs",
    },
    "a-deploy-is-followed-by-a-fresh-refresh": {
      title:
        "a build refreshes a catalog whose last refresh another build could not finish, and waits after its own",
      invariant: "apps-deploy-refreshes-afresh",
    },
    "a-refresh-cut-off-leaves-nothing-behind": {
      title:
        "after a call ended with a refresh it could not stop, the next call ends without waiting",
      invariant: "apps-refresh-cut-off-holds-no-later-call",
    },
  },
} as const satisfies TestFile;
