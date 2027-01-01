import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-tool-call-busy",
  kind: "invariant",
  tests: {
    "requests-run-during-a-read": {
      title:
        "where every request shares one database connection, listing and counting calls lets other requests run after each small step",
      invariant: "activity-reads-let-requests-run",
    },
    "requests-run-while-a-filter-finds-nothing": {
      title:
        "where every request shares one database connection, a filter whose calls are all older than the range lets other requests run after each small step",
      invariant: "activity-filters-let-requests-run",
    },
    "a-page-reads-few-calls": {
      title:
        "after the clean-up job has run, a page of a long log reads only about the calls it shows, also when the log was vacuumed before the server started",
      invariant: "activity-pages-read-few-calls",
    },
    "choices-read-few-calls": {
      title:
        "naming the members of a long log reads only a few of their calls, also for members with few calls or none",
      invariant: "activity-choices-read-few-calls",
    },
  },
} as const satisfies TestFile;
