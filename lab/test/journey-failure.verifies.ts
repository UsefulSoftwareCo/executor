import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "journey-failure",
  kind: "invariant",
  tests: {
    "follows-memory-kill": {
      title:
        "a journey that ran while the kernel killed a process for memory has no verdict, passed or failed, and a failed one keeps its own failure",
      invariant: "journey-failure-follows-memory-kill",
    },
    "follows-network-change": {
      title:
        "a failed journey is an environment failure when its browser saw a network change, and keeps its own failure",
      invariant: "journey-failure-follows-network-change",
    },
  },
} as const satisfies TestFile;
