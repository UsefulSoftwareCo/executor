import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-cache-hold-leases",
  kind: "invariant",
  tests: {
    "failed-renewals-keep-the-lease": {
      title:
        "each lease renews on time through isolated failures and unanswered requests until the store refuses",
      invariant: "app-cache-leases-survive-failed-renewals",
    },
    "late-refusal": {
      title:
        "a late refusal for an expired lease cannot stop renewal or release of its replacement",
      invariant: "app-cache-lease-renewals-respect-replacement",
    },
  },
} as const satisfies TestFile;
