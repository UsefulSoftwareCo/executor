import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-event-filters",
  kind: "invariant",
  tests: {
    "values-fit": {
      title:
        "a subscription's values fit an event's declared filters by type, choices, length and bounds, alone or combined and through references",
      invariant: "event-filter-values-fit-their-declaration",
    },
    "nested-filters": {
      title:
        "a filter that refers to itself accepts a value that ends, and one whose check has no end or is not a schema is told apart from a value that does not fit",
      invariant: "event-filter-check-has-a-limit",
    },
    "pattern-and-format": {
      title:
        "a subscription's value is saved whatever a filter's pattern or format says, and an undeclared filter or a value of another type is not",
      invariant: "event-filter-pattern-is-not-applied-to-subscribers",
    },
  },
} as const satisfies TestFile;
