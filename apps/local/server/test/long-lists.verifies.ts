import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-long-lists",
  kind: "invariant",
  tests: {
    "every-approval-and-agent-is-listed": {
      title: "on Local, 131 approvals and 131 connected agents are all listed",
      invariant: "local-lists-every-approval-and-agent",
    },
  },
} as const satisfies TestFile;
