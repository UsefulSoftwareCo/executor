import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-schedules",
  kind: "invariant",
  tests: {
    "server-names-the-approval-mode": {
      title: "a schedule's approvals box names its chosen mode in the server's HTML",
      invariant: "schedule-approvals-named-in-server-html",
    },
  },
} as const satisfies TestFile;
