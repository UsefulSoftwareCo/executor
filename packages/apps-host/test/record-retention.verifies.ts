import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-record-retention",
  kind: "invariant",
  tests: {
    "markers-under-the-limit-are-not-read": {
      title: "with 10,000 removal markers kept, a clean-up reads almost none of them",
      invariant: "apps-host-clean-up-reads-no-kept-markers",
    },
    "newest-markers-stay-at-the-limit": {
      title:
        "when more traces are removed than markers are kept, by age or by the size limit, exactly the newest markers stay",
      invariant: "apps-host-newest-markers-stay",
    },
    "a-long-clean-up-goes-in-steps": {
      title:
        "when an app's records are far over their size limit, each clean-up removes a bounded part, oldest first, says that more is left, and keeps what it removed across a restart until the records fit",
      invariant: "apps-host-long-clean-up-in-steps",
    },
    "a-begun-batch-is-finished-first": {
      title:
        "a clean-up that stopped inside a run with thousands of steps goes on with that run after a restart, leaves its marker, and doesn't touch a call that ended meanwhile",
      invariant: "apps-host-begun-batch-finished-first",
    },
    "a-changed-record-leaves-the-batch": {
      title:
        "a run that ended again and a call that changed after a clean-up chose them are kept by the next one",
      invariant: "apps-host-changed-record-leaves-batch",
    },
    "a-busy-app-is-cleaned-up": {
      title:
        "an app whose records are over their size limit is cleaned up while one of its calls is still open",
      invariant: "apps-host-busy-app-cleaned-up",
    },
    "earlier-markers-count-after-a-restart": {
      title:
        "after a restart, clean-ups keep exactly the newest markers when the version before this one wrote and trimmed the older ones, and that version finds nothing more to trim",
      invariant: "apps-host-earlier-markers-count",
    },
    "calls-kept-for-their-period": {
      title:
        "a call that succeeded is kept for 30 days and one that failed for 90, each to the millisecond",
      invariant: "apps-host-calls-kept-for-their-period",
    },
    "traces-kept-for-their-period": {
      title:
        "a trace is kept for 30 days, or 90 when it holds an error or its call failed, and its marker for 30 days after that",
      invariant: "apps-host-traces-kept-for-their-period",
    },
  },
} as const satisfies TestFile;
