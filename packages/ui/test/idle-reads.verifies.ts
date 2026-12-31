import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-idle-reads",
  kind: "invariant",
  tests: {
    "read-again-before-the-connection-closes": {
      title:
        "whenever its last answer arrives, a page left alone reads again before the browser closes its quiet connection",
      invariant: "dashboard-idle-reads-keep-the-connection",
    },
  },
} as const satisfies TestFile;
