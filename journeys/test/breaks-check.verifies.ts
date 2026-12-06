import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "journeys-breaks-check",
  kind: "invariant",
  tests: {
    "refuses-each-broken-rule": {
      title:
        "features:check accepts journeys whose breaks are a product patch that applies and a description naming where they fail, and refuses each broken break rule, naming the rule and the journey",
      invariant: "breaks-check-refuses-each-rule",
    },
  },
} as const satisfies TestFile;
