import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-cache-calls",
  kind: "invariant",
  tests: {
    "dropped-reads-run-once-more": {
      title:
        "a dropped cache read runs once more on a new connection, and a dropped write never does",
      invariant: "cloud-dropped-cache-reads-run-once-more",
    },
    "a-lost-answer-never-gives-two-loads": {
      title:
        "a repeated acquire whose first answer was lost changes no data and claims no second lease",
      invariant: "cloud-repeated-acquire-claims-once",
    },
  },
} as const satisfies TestFile;
