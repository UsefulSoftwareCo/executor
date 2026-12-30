import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-tool-call-matching",
  kind: "invariant",
  tests: {
    "names-only-set-filters": {
      title:
        "an Activity list read names only the filters its request sets, each with a bound value",
      invariant: "activity-list-names-only-set-filters",
    },
    "status-finds-every-call": {
      title: "Activity filtered by a status lists every call with that status and no other",
      invariant: "activity-status-filter-finds-every-call",
    },
  },
} as const satisfies TestFile;
