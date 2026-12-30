import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-fresh-connections",
  kind: "invariant",
  tests: {
    "never-reused": {
      title:
        "the harness's fetch and HTTP client send every request on a connection of its own, so a server that resets any connection on its second request answers them all",
      invariant: "harness-requests-never-ride-a-reused-connection",
    },
  },
} as const satisfies TestFile;
