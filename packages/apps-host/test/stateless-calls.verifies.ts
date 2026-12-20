import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-stateless-calls",
  kind: "invariant",
  tests: {
    "streamed-response-uses-the-database-after-headers": {
      title:
        "a request whose body streams after its headers keeps its database until the body has ended: a transaction with a savepoint rolled back and a write after the headers both land, and its record ends ok",
      invariant: "apps-host-invocation-outlives-streamed-headers",
    },
    "failed-call-transaction-rolled-back-at-once": {
      title:
        "a call that fails with a transaction open has the transaction rolled back at once, so its write is gone and the next call reads the database without waiting on it",
      invariant: "apps-host-failed-call-rolls-back-its-transaction",
    },
    "app-sql-cannot-reach-host-tables": {
      title:
        "the app's SQL runs on its own database only: it lists only its own tables and cannot read, change or drop the app host's records or admissions",
      invariant: "apps-host-app-sql-isolated-from-host",
    },
    "stopped-call-ends-its-stream-and-tells-the-app": {
      title:
        "a call the host stops while its body streams (a deploy) has its body ended at once and the app's side of it cancelled, the app is told it was stopped, and its record ends cut off",
      invariant: "apps-host-stopped-call-stops-the-app",
    },
  },
} as const satisfies TestFile;
