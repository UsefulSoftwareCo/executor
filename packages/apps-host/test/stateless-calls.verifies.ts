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
    "refused-call-says-it-did-not-run": {
      title:
        "a tool call to an app that was removed or whose database is full is refused with the reason, and the refusal says that the call did not run and is not worth sending again",
      invariant: "apps-host-refused-call-says-it-did-not-run",
    },
    "app-cannot-say-a-call-did-not-run": {
      title:
        "an app that answers a tool call with the app host's own headers, with a body or without one, is not taken for a call that did not run",
      invariant: "apps-host-alone-says-a-call-did-not-run",
    },
  },
} as const satisfies TestFile;
