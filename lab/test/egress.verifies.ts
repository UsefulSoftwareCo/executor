import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-egress",
  kind: "invariant",
  tests: {
    "only-loopback": {
      title: "the egress guard treats only loopback as reachable",
      invariant: "egress-allows-only-loopback",
    },
    "registered-sockets": {
      title:
        "beyond loopback, the egress guard admits only the exact host and port the harness registered",
      invariant: "egress-admits-only-registered-sockets",
    },
  },
} as const satisfies TestFile;
