import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "journeys-feature-map-check",
  kind: "invariant",
  tests: {
    "refuses-each-broken-rule": {
      title:
        "features:check accepts a valid feature map and refuses each broken feature map rule, naming the rule and the feature",
      invariant: "feature-map-check-refuses-each-rule",
    },
  },
} as const satisfies TestFile;
