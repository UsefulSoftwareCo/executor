import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-app-database",
  kind: "invariant",
  tests: {
    "legacy-facet-data-readable-by-app-database": {
      title:
        "the data an app's own code wrote in its facet before apps were stateless is read and written by the host's AppDatabase in that facet after a restart, with no migration",
      invariant: "apps-host-app-database-keeps-facet-data",
    },
    "oversized-results-refused": {
      title:
        "a statement that returns more than the host's rows or bytes, and a batch of more statements than it runs, are refused instead of read into the host's memory, a read-only query's own limits only narrow the host's, and the database answers the next statement",
      invariant: "apps-host-app-sql-results-bounded",
    },
    "savepoint-outcome-is-its-own": {
      title:
        "a savepoint opened after a statement in its transaction failed gets its own outcome, not that failure, so its writes commit; and no more than 32 savepoints are open at once",
      invariant: "apps-host-savepoint-outcome-its-own",
    },
    "transaction-commands-released": {
      title:
        "the database releases every command of an app's transaction, whether the transaction commits or rolls back, so none keeps the app and its host loaded",
      invariant: "apps-host-transaction-commands-released",
    },
    "transaction-lifetime-bounded": {
      title:
        "a transaction that keeps sending commands is rolled back once it has been open the host's longest, though no gap between its commands reached the idle limit",
      invariant: "apps-host-transaction-lifetime-bounded",
    },
  },
} as const satisfies TestFile;
