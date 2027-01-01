import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-listening-ports",
  kind: "invariant",
  tests: {
    "one-port-per-engine": {
      title: "each app engine Local starts listens on one port",
      invariant: "local-app-engines-open-one-port",
    },
  },
} as const satisfies TestFile;
