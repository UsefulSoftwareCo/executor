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
    "quick-cleanups-cost-no-line": {
      title:
        "a Worker or Durable Object invocation logs its cleanup only when it took 100 ms or more, and its summary reports that time as a slow cleanup",
      invariant: "cloud-quick-cleanups-cost-no-log-line",
    },
    "tail-runs-log-no-timing": {
      title:
        "a run of the tail Worker logs only its initialization and a wait that took time, still cleans up and still fails when its handler does, while a fetch, a scheduled run and a call from another Worker also log their response and a slow cleanup",
      invariant: "cloud-tail-runs-log-no-timing",
    },
  },
} as const satisfies TestFile;
