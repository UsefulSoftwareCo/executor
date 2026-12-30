import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-stateless-wakes",
  kind: "invariant",
  tests: {
    "wake-runs-at-the-reported-time-once": {
      title:
        "work a call stores for later is run by one wake() from the app host's alarm at the time the call reported, and nothing wakes the app again once that wake reports nothing left",
      invariant: "apps-host-wake-at-reported-time",
    },
    "wake-reported-during-a-wake-is-kept": {
      title:
        "a wake a call reports while a wake() runs is kept even when that wake()'s own report, read before the call stored its work, says nothing is due, so the work runs",
      invariant: "apps-host-wake-reported-during-wake-kept",
    },
    "one-wake-at-a-time-across-a-deploy": {
      title:
        "a deploy that lands while a wake() runs starts its own wake() of the new build only once the running one has ended, so no two wake()s of an app ever run at once",
      invariant: "apps-host-one-wake-at-a-time",
    },
  },
} as const satisfies TestFile;
