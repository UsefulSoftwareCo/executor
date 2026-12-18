import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-resource-atoms",
  kind: "invariant",
  tests: {
    "scoped-first-pages": {
      title:
        "a confirmed workflow start updates the matching first pages before revalidation and leaves other scopes, filters and cursors alone",
      invariant: "dashboard-workflow-start-scoped-first-pages",
    },
    "scoped-webhooks": {
      title:
        "webhook reads and actions stay scoped and only the host's denial rule clears previously loaded data",
      invariant: "dashboard-webhooks-scope-and-denial",
    },
  },
} as const satisfies TestFile;
