import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-start-batch-reads",
  kind: "invariant",
  tests: {
    "lost-reply-is-a-lost-connection": {
      title:
        "reads whose batch loses its connection before they are answered fail as a lost connection, and any other unfinished batch stays Executor's own failure",
      invariant: "dashboard-batch-lost-connection",
    },
  },
} as const satisfies TestFile;
