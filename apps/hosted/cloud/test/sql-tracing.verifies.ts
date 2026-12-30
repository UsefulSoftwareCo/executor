import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-sql-tracing",
  kind: "invariant",
  tests: {
    "same-text-reuses-its-plan": {
      title:
        "where plans are reused, a statement reaches the database with the same text and parameters in every trace",
      invariant: "traced-statements-keep-their-text",
    },
  },
} as const satisfies TestFile;
