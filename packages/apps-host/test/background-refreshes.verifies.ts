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
    "a-refresh-cut-off-leaves-nothing-behind": {
      title: "after a call ended with its refresh unfinished, the next call ends without waiting",
      invariant: "apps-refresh-cut-off-holds-no-later-call",
    },
  },
} as const satisfies TestFile;
