import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "journeys-journeys-check",
  kind: "invariant",
  tests: {
    "refuses-each-broken-rule": {
      title:
        "features:check accepts a valid set of journeys and blocked behaviors, and refuses each broken journey or blocked-list rule, naming the rule and the journey",
      invariant: "journeys-check-refuses-each-rule",
    },
  },
} as const satisfies TestFile;
