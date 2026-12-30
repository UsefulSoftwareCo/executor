import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-seats",
  kind: "invariant",
  tests: {
    "ended-plan-is-told-once": {
      title:
        "an organization whose plan ended is noted once, and its seats are sent again on its next plan",
      invariant: "ended-plan-sends-no-seats",
    },
    "others-are-still-checked": {
      title:
        "an organization billing cannot answer for leaves the others checked and the run partial",
      invariant: "seat-check-reports-each-organization",
    },
  },
} as const satisfies TestFile;
