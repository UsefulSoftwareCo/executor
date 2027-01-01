import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-removal-counts",
  kind: "invariant",
  tests: {
    "overdue-removals-are-counted": {
      title:
        "the every-minute job reports removals that have run for over an hour, earlier ones apart, and starts every removal even when it cannot count them",
      invariant: "organization-removal-job-counts-overdue-removals",
    },
    "waiting-removals-are-counted": {
      title:
        "the every-minute job reports how many organizations are on hold and how many are being erased, and reports neither when it cannot count them",
      invariant: "organization-removal-job-counts-waiting-removals",
    },
  },
} as const satisfies TestFile;
