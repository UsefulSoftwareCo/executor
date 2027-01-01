import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-empty-database",
  kind: "invariant",
  tests: {
    "same-as-a-new-database": {
      title:
        "a database a test opens from the run's empty cluster has the version, settings, roles, schemas, extensions and relations of one Postgres has just created, and no table",
      invariant: "empty-test-database-is-a-new-database",
    },
    "each-database-is-its-own": {
      title:
        "what one test database holds is never in another, whether that one was open beside it or opened after it",
      invariant: "test-databases-share-nothing",
    },
  },
} as const satisfies TestFile;
