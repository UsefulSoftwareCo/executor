import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-invocation-phases",
  kind: "invariant",
  tests: {
    "idle-waits-cost-no-line": {
      title:
        "a Worker or Durable Object invocation logs its initialization always and its wait only when it waited, and its summary reads an unlogged wait before a response as 0",
      invariant: "cloud-idle-waits-cost-no-log-line",
    },
  },
} as const satisfies TestFile;
